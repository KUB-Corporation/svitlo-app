package ua.khm.svitlo

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject
import java.lang.reflect.InvocationTargetException
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

object SvitloNotificationHelper {
    const val LIVE_NOTIFICATION_ID = 5101
    private const val ALERT_NOTIFICATION_ID = 5102
    private const val CHANGE_NOTIFICATION_ID = 5103
    private const val CHANNEL_LIVE = "svitlo_live_status"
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
        })
        manager.createNotificationChannel(NotificationChannel(CHANNEL_ALERTS, "Важливі сповіщення", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Нагадування та зміни графіка відключень"
            enableVibration(true)
        })
    }

    fun liveStatus(context: Context): Notification {
        val prefs = SvitloPrefs.prefs(context)
        val queue = SvitloPrefs.queue(context)
        val state = prefs.getString(SvitloPrefs.KEY_STATUS_TEXT, "Статус невідомий") ?: "Статус невідомий"
        val timestamp = prefs.getLong(SvitloPrefs.KEY_NEXT_SWITCH, 0L)
        val whenText = if (state == "Світла немає") "Увімкнуть" else "Світло до"
        val time = if (timestamp > 0) SimpleDateFormat("HH:mm", Locale("uk", "UA")).format(Date(timestamp)) else "—"
        val title = "$whenText $time"
        val shortText = "${when (state) {
            "Світло є" -> "Є"
            "Світла немає" -> "Нема"
            else -> "?"
        }} • $time"
        val color = when (state) {
            "Світло є" -> GREEN
            "Світла немає" -> RED
            else -> UNKNOWN
        }
        val builder = notificationBuilder(context, CHANNEL_LIVE)
            .setSmallIcon(R.drawable.ic_stat_svitlo)
            .setContentTitle(title)
            .setContentText("Черга $queue • $state")
            .setCategory(Notification.CATEGORY_STATUS)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(timestamp > 0)
            .setWhen(timestamp)
            .setUsesChronometer(timestamp > System.currentTimeMillis())
            .setColor(color)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) builder.setChronometerCountDown(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setColorized(true)
        applyPromotedFields(builder, shortText)
        applyDayStatusStyle(builder, SvitloPrefs.statusJson(context), queue)
        return builder.build()
    }

    fun clearLiveStatus(context: Context) {
        context.getSystemService(NotificationManager::class.java).cancel(LIVE_NOTIFICATION_ID)
    }

    fun showLiveStatus(context: Context) {
        if (SvitloPrefs.alwaysShow(context)) {
            createChannels(context)
            context.getSystemService(NotificationManager::class.java)
                .notify(LIVE_NOTIFICATION_ID, liveStatus(context))
        } else {
            clearLiveStatus(context)
        }
    }

    fun showPreOutage(context: Context, queue: String, switchAt: Long) {
        createChannels(context)
        val title = "Вимкнуть о ${SimpleDateFormat("HH:mm", Locale("uk", "UA")).format(Date(switchAt))}"
        val shortText = "Вимкнуть • ${SimpleDateFormat("HH:mm", Locale("uk", "UA")).format(Date(switchAt))}"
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
        applyPromotedFields(builder, shortText)
        context.getSystemService(NotificationManager::class.java).notify(ALERT_NOTIFICATION_ID, builder.build())
        planNextReminder(context, SvitloPrefs.statusJson(context), queue, switchAt)
    }

    fun showScheduleChanged(context: Context, queue: String) {
        createChannels(context)
        val nextSwitch = SvitloPrefs.prefs(context).getLong(SvitloPrefs.KEY_NEXT_SWITCH, 0L)
        val shortText = "Графік • $queue"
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
        applyPromotedFields(notification, shortText)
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

    private data class DaySegment(val start: Int, val end: Int, val on: Boolean?) {
        val length: Int get() = end - start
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

    private fun applyDayStatusStyle(builder: Notification.Builder, statusJson: String, queue: String) {
        val segments = daySegments(statusJson, queue)
        if (segments.isEmpty()) return
        if (Build.VERSION.SDK_INT >= 36) {
            val style = Notification.ProgressStyle()
                .setStyledByProgress(false)
                .setProgress(Calendar.getInstance().let {
                    it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE)
                })
            segments.forEach { segment ->
                val color = when (segment.on) {
                    true -> GREEN
                    false -> RED
                    null -> UNKNOWN
                }
                style.addProgressSegment(Notification.ProgressStyle.Segment(segment.length).setColor(color))
            }
            builder.setStyle(style)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            builder.setStyle(Notification.BigPictureStyle().bigPicture(dayStatusBitmap(segments)))
        }
    }

    private fun daySegments(statusJson: String, queue: String): List<DaySegment> {
        val root = try {
            JSONObject(statusJson)
        } catch (_: org.json.JSONException) {
            return emptyList()
        }
        val intervals = intervalsFor(root, queue, "today") ?: return emptyList()
        val parsed = mutableListOf<DaySegment>()
        for (index in 0 until intervals.length()) {
            val interval = intervals.optJSONObject(index) ?: continue
            val start = (interval.optString("from").ifEmpty { interval.optString("start") }).toMinuteOrNull() ?: continue
            val end = (interval.optString("to").ifEmpty { interval.optString("end") }).toMinuteOrNull() ?: continue
            if (start >= end || start >= 1440) continue
            val on = interval.optString("state").let { value ->
                if (value.isNotEmpty()) value == "on" else interval.optBoolean("on", false)
            }
            parsed.add(DaySegment(start.coerceAtLeast(0), end.coerceAtMost(1440), on))
        }
        if (parsed.isEmpty()) return emptyList()
        parsed.sortBy { it.start }
        val complete = mutableListOf<DaySegment>()
        var cursor = 0
        parsed.forEach { interval ->
            val start = interval.start.coerceAtLeast(cursor)
            if (start > cursor) complete.add(DaySegment(cursor, start, null))
            val end = interval.end.coerceAtMost(1440)
            if (end > start) complete.add(DaySegment(start, end, interval.on))
            cursor = maxOf(cursor, end)
        }
        if (cursor < 1440) complete.add(DaySegment(cursor, 1440, null))
        return complete.filter { it.length > 0 }
    }

    private fun dayStatusBitmap(segments: List<DaySegment>): Bitmap {
        val width = 960
        val height = 120
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val padding = 32f
        val trackTop = 42f
        val trackBottom = 82f
        val trackWidth = width - padding * 2
        val backgroundPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF263241.toInt() }
        canvas.drawRoundRect(RectF(padding, trackTop, width - padding, trackBottom), 12f, 12f, backgroundPaint)
        canvas.save()
        canvas.clipRect(padding, trackTop, width - padding, trackBottom)
        segments.forEach { segment ->
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = when (segment.on) {
                    true -> GREEN
                    false -> RED
                    null -> UNKNOWN
                }
            }
            val left = padding + trackWidth * segment.start / 1440f
            val right = padding + trackWidth * segment.end / 1440f
            canvas.drawRect(left, trackTop, right, trackBottom, paint)
        }
        canvas.restore()
        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 20f
        }
        listOf(0, 360, 720, 1080, 1440).forEach { minute ->
            val label = when (minute) {
                1440 -> "24"
                else -> String.format(Locale.ROOT, "%02d", minute / 60)
            }
            val x = padding + trackWidth * minute / 1440f
            canvas.drawText(label, (x - if (minute == 1440) 20f else 0f).coerceIn(0f, width - 32f), 28f, labelPaint)
        }
        val now = Calendar.getInstance().let {
            it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE)
        }
        val markerX = padding + trackWidth * now / 1440f
        val markerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            strokeWidth = 4f
        }
        canvas.drawLine(markerX, trackTop - 8f, markerX, trackBottom + 8f, markerPaint)
        return bitmap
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
