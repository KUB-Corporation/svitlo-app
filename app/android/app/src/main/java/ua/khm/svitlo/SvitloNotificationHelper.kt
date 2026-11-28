package ua.khm.svitlo

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.lang.reflect.InvocationTargetException
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

object SvitloNotificationHelper {
    const val LIVE_NOTIFICATION_ID = 1001
    const val LIVE_CAPSULE_NOTIFICATION_ID = 1002
    const val ACTION_REPOST_ONGOING = "ua.khm.svitlo.ACTION_REPOST_ONGOING"
    private const val LEGACY_LIVE_NOTIFICATION_ID = 5101
    private const val ALERT_NOTIFICATION_ID = 5102
    private const val CHANGE_NOTIFICATION_ID = 5103
    private const val CHANNEL_LIVE = "svitlo_live_status"
    private const val CHANNEL_LIVE_CAPSULE = "svitlo_live_capsule"
    private const val CHANNEL_ALERTS = "svitlo_alerts"
    private const val REMINDER_REQUEST_CODE = 6310
    private const val GREEN = 0xFF10B981.toInt()
    private const val RED = 0xFFEF4444.toInt()
    private const val UNKNOWN = 0xFF64748B.toInt()

    fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL_LIVE, "Постійний статус", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Живий таймер до наступної зміни графіка"
            setShowBadge(false)
            enableLights(false)
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
        manager.createNotificationChannel(NotificationChannel(CHANNEL_LIVE_CAPSULE, "Жива капсула", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Статус світла для системної живої капсули"
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
        manager.createNotificationChannel(NotificationChannel(CHANNEL_ALERTS, "Важливі сповіщення", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Нагадування та зміни графіка відключень"
            enableVibration(true)
        })
    }

    fun liveStatus(context: Context): Notification {
        val queue = SvitloPrefs.queue(context)
        val status = currentStatus(context, queue)
        return buildOngoingNotification(context, status, queue)
    }

    fun clearLiveStatus(context: Context) {
        context.getSystemService(NotificationManager::class.java).cancel(LIVE_CAPSULE_NOTIFICATION_ID)
    }

    fun showLiveStatus(context: Context) {
        updateAllNotifications(context)
    }

    fun updateAllNotifications(context: Context) {
        createChannels(context)
        val queue = SvitloPrefs.queue(context)
        val status = currentStatus(context, queue)
        val notifications = NotificationManagerCompat.from(context)
        notifications.cancel(LEGACY_LIVE_NOTIFICATION_ID)
        val liveCapsuleEnabled = SvitloPrefs.liveCapsuleEnabled(context)
        if (!liveCapsuleEnabled) {
            notifications.cancel(LIVE_CAPSULE_NOTIFICATION_ID)
        }
        if (!hasNotificationPermission(context)) return

        try {
            notifications.notify(LIVE_NOTIFICATION_ID, buildOngoingNotification(context, status, queue))
        } catch (error: SecurityException) {
            Log.w("SvitloNotifications", "Could not publish the timeline notification", error)
        }
        if (liveCapsuleEnabled) {
            try {
                notifications.notify(LIVE_CAPSULE_NOTIFICATION_ID, buildLiveCapsule(context, status, queue))
            } catch (error: SecurityException) {
                Log.w("SvitloNotifications", "Could not publish the Live Capsule notification", error)
            }
        }
    }

    fun hasNotificationPermission(context: Context): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    }

    private data class CurrentStatus(
        val queue: String,
        val timeline: List<TimelineSegment>,
        val isLightOn: Boolean,
        val currentFrom: String,
        val currentTo: String,
        val shifted: Boolean,
        val previousEnd: String?,
        val previousStart: String?
    ) {
        val nextChangeAt: String get() = currentTo
    }

    private fun currentStatus(context: Context, queue: String): CurrentStatus? {
        val root = try {
            JSONObject(SvitloPrefs.statusJson(context))
        } catch (_: org.json.JSONException) {
            return null
        }
        if (root.optString("sourceStatus") in listOf("fallback_empty", "mock")) return null

        val kyiv = SvitloSchedule.getKyivNow()
        val queueObject = root.optJSONObject("queues")?.optJSONObject(queue)
        var timelineJson = queueObject?.optJSONArray("timeline")
        val rootDate = root.optString("date")
        if (rootDate.isNotBlank() && rootDate != kyiv.dateStr) {
            val tomorrow = root.optJSONObject("tomorrow")
            if (tomorrow?.optString("date") == kyiv.dateStr) {
                timelineJson = tomorrow.optJSONObject("queues")?.optJSONArray(queue) ?: timelineJson
            }
        }
        if (timelineJson == null) {
            timelineJson = queueObject?.optJSONObject("today")?.optJSONArray("intervals")
        }
        val timeline = mutableListOf<TimelineSegment>()
        if (timelineJson != null) {
            for (index in 0 until timelineJson.length()) {
                val interval = timelineJson.optJSONObject(index) ?: continue
                val from = interval.optString("from", interval.optString("start", "00:00"))
                val to = interval.optString("to", interval.optString("end", "24:00"))
                val state = interval.optString("state")
                val on = if (state.isNotEmpty()) state == "on" else interval.optBoolean("on", false)
                timeline.add(TimelineSegment(from, to, on))
            }
        }
        if (timeline.isEmpty()) return null

        val active = timeline.firstOrNull { segment ->
            val start = SvitloSchedule.hhmmToMinutes(segment.from, false) ?: return@firstOrNull false
            val end = SvitloSchedule.hhmmToMinutes(segment.to, true) ?: return@firstOrNull false
            kyiv.totalMinutes in start until end
        } ?: timeline.last()
        return CurrentStatus(
            queue = queue,
            timeline = timeline,
            isLightOn = active.on,
            currentFrom = active.from,
            currentTo = active.to,
            shifted = queueObject?.optBoolean("shifted", false) ?: false,
            previousEnd = queueObject?.optString("previousEnd")?.takeIf { it.isNotBlank() && it != "null" },
            previousStart = queueObject?.optString("previousStart")?.takeIf { it.isNotBlank() && it != "null" }
        )
    }

    private fun formatRemainingCountdown(status: CurrentStatus?): String {
        if (status == null) return "очікування даних"
        if (status.isLightOn && status.currentFrom == "00:00" && status.currentTo == "24:00") return "цілодобово"
        val kyiv = SvitloSchedule.getKyivNow()
        val targetMinutes = SvitloSchedule.hhmmToMinutes(status.nextChangeAt, true) ?: 1440
        val remaining = (targetMinutes - kyiv.totalMinutes).coerceAtLeast(0)
        if (remaining <= 0) return "менше 1 хв"
        val hours = remaining / 60
        val minutes = remaining % 60
        return when {
            hours > 0 && minutes > 0 -> "залишилось ${hours} год ${minutes} хв"
            hours > 0 -> "залишилось ${hours} год"
            else -> "залишилось ${minutes} хв"
        }
    }

    private fun buildShiftNote(status: CurrentStatus?): String? {
        if (status == null || !status.shifted) return null
        return when {
            !status.previousEnd.isNullOrBlank() -> "⚠️ Перенесено: було до ${status.previousEnd}"
            !status.previousStart.isNullOrBlank() -> "⚠️ Перенесено: початок був о ${status.previousStart}"
            else -> null
        }
    }

    private fun buildOngoingNotification(context: Context, status: CurrentStatus?, selectedQueue: String): Notification {
        val countdown = formatRemainingCountdown(status)
        val shiftNote = buildShiftNote(status)
        val activeQueue = status?.queue ?: selectedQueue
        val title = if (status == null) "⚡ Світло • $selectedQueue" else "⚡ Світло • ${status.queue}"
        val fallbackBody = if (status == null) {
            "Відкрийте додаток або перевірте інтернет для завантаження графіку"
        } else {
            val currentState = if (status.isLightOn) "Світло є" else "Світла немає"
            "$currentState • $countdown • ${shiftNote ?: "Період ${status.currentFrom}–${status.currentTo}"}"
        }
        val compactBitmap = SvitloTimelineRenderer.render(status?.timeline, includeHourLabels = false)
        val expandedBitmap = SvitloTimelineRenderer.render(
            timeline = status?.timeline,
            includeHourLabels = true,
            labelColor = ContextCompat.getColor(context, R.color.notif_timeline_label)
        )
        val collapsedViews = RemoteViews(context.packageName, R.layout.notification_svitlo_collapsed).apply {
            setTextViewText(R.id.notif_collapsed_title, title)
            setTextViewText(R.id.notif_collapsed_countdown, countdown)
            setViewVisibility(R.id.notif_collapsed_shift, if (shiftNote != null) View.VISIBLE else View.GONE)
            setImageViewBitmap(R.id.notif_collapsed_timeline, compactBitmap)
        }
        val expandedViews = RemoteViews(context.packageName, R.layout.notification_svitlo_expanded).apply {
            setTextViewText(R.id.notif_expanded_title, title)
            setTextViewText(R.id.notif_expanded_queue, "Черга $activeQueue")
            setTextViewText(
                R.id.notif_expanded_countdown,
                if (status == null) "Оновіть розклад у додатку" else "$countdown • Період ${status.currentFrom}–${status.currentTo}"
            )
            if (shiftNote == null) {
                setViewVisibility(R.id.notif_expanded_shift, View.GONE)
            } else {
                setViewVisibility(R.id.notif_expanded_shift, View.VISIBLE)
                setTextViewText(R.id.notif_expanded_shift, shiftNote)
            }
            setImageViewBitmap(R.id.notif_expanded_timeline, expandedBitmap)
        }
        return NotificationCompat.Builder(context, CHANNEL_LIVE)
            .setSmallIcon(R.drawable.ic_stat_svitlo)
            .setContentTitle(title)
            .setContentText(fallbackBody)
            .setStyle(NotificationCompat.DecoratedCustomViewStyle())
            .setCustomContentView(collapsedViews)
            .setCustomBigContentView(expandedViews)
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openAppPendingIntent(context))
            .setDeleteIntent(repostOngoingPendingIntent(context))
            .build()
    }

    private fun buildLiveCapsule(context: Context, status: CurrentStatus?, queue: String): Notification {
        val prefs = SvitloPrefs.prefs(context)
        val stateText = prefs.getString(SvitloPrefs.KEY_STATUS_TEXT, "Статус невідомий") ?: "Статус невідомий"
        val isLightOn = status?.isLightOn ?: when (stateText) {
            "Світло є" -> true
            "Світла немає" -> false
            else -> null
        }
        val timestamp = nextSwitchTimestamp(context, status)
        val timeText = if (timestamp > 0) {
            SimpleDateFormat("HH:mm", Locale("uk", "UA")).format(Date(timestamp))
        } else {
            "—"
        }
        val shortText = "${when (isLightOn) {
            true -> "Є"
            false -> "Нема"
            null -> "?"
        }} $timeText"
        val color = when (isLightOn) {
            true -> GREEN
            false -> RED
            null -> UNKNOWN
        }
        val builder = notificationBuilder(context, CHANNEL_LIVE_CAPSULE)
            .setSmallIcon(R.drawable.ic_stat_svitlo)
            .setContentTitle(
                "${when (isLightOn) {
                    true -> "Світло є"
                    false -> "Немає світла"
                    null -> "Статус невідомий"
                }} • до $timeText"
            )
            .setContentText("Черга $queue • Залишилось до зміни")
            .setCategory(Notification.CATEGORY_STATUS)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(timestamp > 0)
            .setWhen(timestamp)
            .setUsesChronometer(timestamp > System.currentTimeMillis())
            .setColor(color)
            .setPriority(Notification.PRIORITY_HIGH)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(openAppPendingIntent(context))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) builder.setChronometerCountDown(true)
        applyPromotedFields(builder, shortText)
        return builder.build()
    }

    private fun nextSwitchTimestamp(context: Context, status: CurrentStatus?): Long {
        if (status == null) return SvitloPrefs.prefs(context).getLong(SvitloPrefs.KEY_NEXT_SWITCH, 0L)
        val targetMinutes = SvitloSchedule.hhmmToMinutes(status.nextChangeAt, true) ?: return 0L
        val calendar = Calendar.getInstance(TimeZone.getTimeZone("Europe/Kyiv"))
        if (targetMinutes >= 1440) {
            calendar.add(Calendar.DAY_OF_YEAR, 1)
            calendar.set(Calendar.HOUR_OF_DAY, 0)
            calendar.set(Calendar.MINUTE, 0)
        } else {
            calendar.set(Calendar.HOUR_OF_DAY, targetMinutes / 60)
            calendar.set(Calendar.MINUTE, targetMinutes % 60)
        }
        calendar.set(Calendar.SECOND, 0)
        calendar.set(Calendar.MILLISECOND, 0)
        return calendar.timeInMillis
    }

    private fun openAppPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            context,
            100,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun repostOngoingPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, SvitloBootReceiver::class.java).apply {
            action = ACTION_REPOST_ONGOING
        }
        return PendingIntent.getBroadcast(
            context,
            101,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun showPreOutage(context: Context, queue: String, switchAt: Long) {
        createChannels(context)
        val title = "Вимкнуть о ${SimpleDateFormat("HH:mm", Locale("uk", "UA")).format(Date(switchAt))}"
        val builder = notificationBuilder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_svitlo)
            .setContentTitle(title)
            .setContentText("Черга $queue • За 15 хвилин вимкнуть світло")
            .setCategory(Notification.CATEGORY_EVENT)
            .setPriority(Notification.PRIORITY_HIGH)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(true)
            .setWhen(switchAt)
            .setUsesChronometer(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) builder.setChronometerCountDown(true)
        setTimeout(builder, 15 * 60 * 1000L)
        context.getSystemService(NotificationManager::class.java).notify(ALERT_NOTIFICATION_ID, builder.build())
        planNextReminder(context, SvitloPrefs.statusJson(context), queue, switchAt)
        updateAllNotifications(context)
    }

    fun showScheduleChanged(context: Context, queue: String) {
        createChannels(context)
        val nextSwitch = SvitloPrefs.prefs(context).getLong(SvitloPrefs.KEY_NEXT_SWITCH, 0L)
        val notification = notificationBuilder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_svitlo)
            .setContentTitle("Графік оновлено")
            .setContentText("Змінився графік для черги $queue на сьогодні або завтра")
            .setCategory(Notification.CATEGORY_EVENT)
            .setPriority(Notification.PRIORITY_HIGH)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(nextSwitch > 0)
            .setWhen(nextSwitch)
            .setUsesChronometer(nextSwitch > System.currentTimeMillis())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) notification.setChronometerCountDown(true)
        setTimeout(notification, 5 * 60 * 1000L)
        val built = notification.build()
        context.getSystemService(NotificationManager::class.java).notify(CHANGE_NOTIFICATION_ID, built)
    }

    fun updateSnapshot(context: Context, statusJson: String, queue: String) {
        val root = JSONObject(statusJson)
        if (root.optString("sourceStatus") in listOf("fallback_empty", "mock")) {
            SvitloPrefs.prefs(context).edit()
                .putString(SvitloPrefs.KEY_STATUS_TEXT, "Немає даних")
                .putLong(SvitloPrefs.KEY_NEXT_SWITCH, 0L)
                .apply()
            return
        }
        val intervals = intervalsFor(root, queue, "today")
        if (intervals == null || intervals.length() == 0) {
            SvitloPrefs.prefs(context).edit()
                .putString(SvitloPrefs.KEY_STATUS_TEXT, "Немає даних")
                .putLong(SvitloPrefs.KEY_NEXT_SWITCH, 0L)
                .apply()
            return
        }
        val currentMinute = Calendar.getInstance().let { it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE) }
        var status = "Немає даних"
        var boundary: Int? = null
        for (index in 0 until intervals.length()) {
            val interval = intervals.optJSONObject(index) ?: continue
            val start = (interval.optString("from").ifEmpty { interval.optString("start") }).toMinuteOrNull() ?: continue
            val end = (interval.optString("to").ifEmpty { interval.optString("end") }).toMinuteOrNull() ?: continue
            val on = interval.optString("state").let { value ->
                if (value.isNotEmpty()) value == "on" else interval.optBoolean("on", false)
            }
            if (currentMinute in start until end) {
                status = if (on) "Світло є" else "Світла немає"
                boundary = end
                break
            }
            if (start > currentMinute && boundary == null) {
                status = if (on) "Світла немає" else "Світло є"
                boundary = start
            }
        }
        val timestamp = boundary?.let { minute ->
            Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, minute / 60)
                set(Calendar.MINUTE, minute % 60)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }.timeInMillis
        } ?: 0L
        SvitloPrefs.prefs(context).edit()
            .putString(SvitloPrefs.KEY_STATUS_TEXT, status)
            .putLong(SvitloPrefs.KEY_NEXT_SWITCH, timestamp)
            .apply()
    }

    fun planNextReminder(context: Context, statusJson: String, queue: String, afterTimestamp: Long = System.currentTimeMillis()) {
        val manager = context.getSystemService(AlarmManager::class.java)
        val pendingIntent = reminderPendingIntent(context, queue, afterTimestamp)
        manager.cancel(pendingIntent)
        val next = findNextSwitch(statusJson, queue, afterTimestamp) ?: return
        val triggerAt = next - 15 * 60 * 1000L
        if (triggerAt <= System.currentTimeMillis()) return
        val scheduledIntent = reminderPendingIntent(context, queue, next)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && manager.canScheduleExactAlarms()) {
            try {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, scheduledIntent)
            } catch (_: SecurityException) {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, scheduledIntent)
            }
        } else {
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, scheduledIntent)
        }
    }

    private fun findNextSwitch(statusJson: String, queue: String, afterTimestamp: Long): Long? {
        val root = JSONObject(statusJson)
        if (root.optString("sourceStatus") in listOf("fallback_empty", "mock")) return null
        val dayKeys = arrayOf("today", "tomorrow")
        for ((index, key) in dayKeys.withIndex()) {
            val intervals = intervalsFor(root, queue, key) ?: continue
            val base = Calendar.getInstance().apply { add(Calendar.DAY_OF_YEAR, index) }
            for (position in 0 until intervals.length()) {
                val interval = intervals.optJSONObject(position) ?: continue
                val state = interval.optString("state")
                val isOn = if (state.isNotEmpty()) state == "on" else interval.optBoolean("on", false)
                if (isOn) continue
                val minute = (interval.optString("from").ifEmpty { interval.optString("start") }).toMinuteOrNull() ?: continue
                val switch = (base.clone() as Calendar).apply {
                    set(Calendar.HOUR_OF_DAY, minute / 60)
                    set(Calendar.MINUTE, minute % 60)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }.timeInMillis
                if (switch > afterTimestamp) return switch
            }
        }
        return null
    }

    private fun intervalsFor(root: JSONObject, queue: String, day: String) =
        if (day == "today") {
            root.optJSONObject("queues")?.optJSONObject(queue)?.optJSONArray("timeline")
                ?: root.optJSONObject("queues")?.optJSONObject(queue)?.optJSONObject(day)?.optJSONArray("intervals")
        } else {
            root.optJSONObject("tomorrow")?.optJSONObject("queues")?.optJSONArray(queue)
                ?: root.optJSONObject("queues")?.optJSONObject(queue)?.optJSONObject(day)?.optJSONArray("intervals")
        }

    private fun reminderPendingIntent(context: Context, queue: String, switchAt: Long): PendingIntent {
        val intent = Intent(context, SvitloAlarmReceiver::class.java)
            .putExtra("queue", queue)
            .putExtra("switchAt", switchAt)
        return PendingIntent.getBroadcast(context, REMINDER_REQUEST_CODE, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun applyPromotedFields(builder: Notification.Builder, shortText: String) {
        if (Build.VERSION.SDK_INT < 36) return
        builder.extras.putBoolean("android.requestPromotedOngoing", true)
        builder.extras.putCharSequence("android.shortCriticalText", shortText)
        invokeOptional(builder, "setRequestPromotedOngoing", true)
        invokeOptional(builder, "setShortCriticalText", shortText)
    }

    private fun setTimeout(builder: Notification.Builder, durationMs: Long) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setTimeoutAfter(durationMs)
    }

    private fun invokeOptional(target: Any, methodName: String, value: Any) {
        try {
            val method = target.javaClass.methods.firstOrNull { candidate ->
                candidate.name == methodName && candidate.parameterTypes.size == 1 &&
                    (candidate.parameterTypes[0].isAssignableFrom(value.javaClass) ||
                        (candidate.parameterTypes[0] == Boolean::class.javaPrimitiveType && value is Boolean))
            } ?: return
            method.invoke(target, value)
        } catch (_: NoSuchMethodException) {
            return
        } catch (_: IllegalAccessException) {
            return
        } catch (_: InvocationTargetException) {
            return
        }
    }

    private fun notificationBuilder(context: Context, channel: String): Notification.Builder {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, channel)
        } else {
            Notification.Builder(context)
        }
    }

    private fun String.toMinuteOrNull(): Int? {
        val parts = split(":")
        if (parts.size != 2) return null
        val hour = parts[0].toIntOrNull() ?: return null
        val minute = parts[1].toIntOrNull() ?: return null
        if (hour !in 0..24 || minute !in 0..59 || (hour == 24 && minute != 0)) return null
        return hour * 60 + minute
    }
}
