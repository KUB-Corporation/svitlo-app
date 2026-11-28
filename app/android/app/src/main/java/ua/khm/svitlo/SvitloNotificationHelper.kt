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
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

object SvitloNotificationHelper {
    const val LIVE_NOTIFICATION_ID = 1001
    const val ACTION_REPOST_ONGOING = "ua.khm.svitlo.ACTION_REPOST_ONGOING"
    private const val LEGACY_LIVE_NOTIFICATION_ID = 5101
    private const val ALERT_NOTIFICATION_ID = 5102
    private const val CHANGE_NOTIFICATION_ID = 5103
    private const val CHANNEL_LIVE = "svitlo_live_status"
    private const val CHANNEL_ALERTS = "svitlo_alerts"
    private const val REMINDER_REQUEST_CODE = 6310

    fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL_LIVE, "Постійний статус", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Таймер до наступної зміни графіка"
            setShowBadge(false)
            enableLights(false)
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

    fun showLiveStatus(context: Context) {
        updateAllNotifications(context)
    }

    fun updateAllNotifications(context: Context) {
        createChannels(context)
        val queue = SvitloPrefs.queue(context)
        val status = currentStatus(context, queue)
        val notifications = NotificationManagerCompat.from(context)
        notifications.cancel(LEGACY_LIVE_NOTIFICATION_ID)
        notifications.cancel(1002)
        if (!hasNotificationPermission(context)) return

        try {
            notifications.notify(LIVE_NOTIFICATION_ID, buildOngoingNotification(context, status, queue))
        } catch (error: SecurityException) {
            Log.w("SvitloNotifications", "Could not publish the timeline notification", error)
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
        val previousStart: String?,
        val nextSwitchTimestampMs: Long
    ) {
        val nextChangeAt: String get() = currentTo
    }

    private fun currentStatus(context: Context, queue: String): CurrentStatus? {
        val root = try {
            JSONObject(SvitloPrefs.statusJson(context))
        } catch (_: org.json.JSONException) {
            return null
        }
        val schedule = SvitloSchedule.currentQueueSchedule(root, queue) ?: return null
        return CurrentStatus(
            queue = queue,
            timeline = schedule.timeline,
            isLightOn = schedule.isLightOn,
            currentFrom = schedule.currentSegment.from,
            currentTo = schedule.currentSegment.to,
            shifted = schedule.shifted,
            previousEnd = schedule.previousEnd,
            previousStart = schedule.previousStart,
            nextSwitchTimestampMs = schedule.nextSwitchTimestampMs
        )
    }

    private fun formatRemainingCountdown(status: CurrentStatus?): String {
        if (status == null) return "очікування даних"
        val remainingSeconds = ((status.nextSwitchTimestampMs - System.currentTimeMillis()) / 1000).coerceAtLeast(0)
        if (remainingSeconds < 60) return "менше 1 хв"
        val hours = remainingSeconds / 3600
        val minutes = (remainingSeconds % 3600) / 60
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
        val title = if (status == null) "Немає графіка на сьогодні" else "⚡ Світло • ${status.queue}"
        val fallbackBody = if (status == null) {
            "Черга $selectedQueue • графік ще не опубліковано"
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
            setTextViewText(
                R.id.notif_collapsed_countdown,
                if (status == null) "Немає графіка на сьогодні" else countdown
            )
            setViewVisibility(R.id.notif_collapsed_shift, if (shiftNote != null) View.VISIBLE else View.GONE)
            setImageViewBitmap(R.id.notif_collapsed_timeline, compactBitmap)
            setViewVisibility(R.id.notif_collapsed_timeline, if (status == null) View.GONE else View.VISIBLE)
        }
        val expandedViews = RemoteViews(context.packageName, R.layout.notification_svitlo_expanded).apply {
            setTextViewText(R.id.notif_expanded_title, title)
            setTextViewText(R.id.notif_expanded_queue, "Черга $activeQueue")
            setTextViewText(
                R.id.notif_expanded_countdown,
                if (status == null) "Немає графіка на сьогодні" else "$countdown • Період ${status.currentFrom}–${status.currentTo}"
            )
            if (shiftNote == null) {
                setViewVisibility(R.id.notif_expanded_shift, View.GONE)
            } else {
                setViewVisibility(R.id.notif_expanded_shift, View.VISIBLE)
                setTextViewText(R.id.notif_expanded_shift, shiftNote)
            }
            setImageViewBitmap(R.id.notif_expanded_timeline, expandedBitmap)
            setViewVisibility(R.id.notif_expanded_timeline, if (status == null) View.GONE else View.VISIBLE)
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
        val title = "Вимкнуть о ${formatKyivTime(switchAt)}"
        val builder = notificationBuilder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_svitlo)
            .setContentTitle(title)
            .setContentText("Черга $queue • За 15 хвилин вимкнуть світло")
            .setCategory(Notification.CATEGORY_EVENT)
            .setPriority(Notification.PRIORITY_HIGH)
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
        val schedule = try {
            SvitloSchedule.currentQueueSchedule(JSONObject(statusJson), queue)
        } catch (_: org.json.JSONException) {
            null
        }
        if (schedule == null) {
            SvitloPrefs.prefs(context).edit()
                .putString(SvitloPrefs.KEY_STATUS_TEXT, "Немає графіка на сьогодні")
                .putLong(SvitloPrefs.KEY_NEXT_SWITCH, 0L)
                .apply()
            return
        }
        SvitloPrefs.prefs(context).edit()
            .putString(SvitloPrefs.KEY_STATUS_TEXT, if (schedule.isLightOn) "Світло є" else "Світла немає")
            .putLong(SvitloPrefs.KEY_NEXT_SWITCH, schedule.nextSwitchTimestampMs)
            .apply()
    }

    fun planNextReminder(context: Context, statusJson: String, queue: String, afterTimestamp: Long = System.currentTimeMillis()) {
        val manager = context.getSystemService(AlarmManager::class.java)
        val pendingIntent = reminderPendingIntent(context, queue, afterTimestamp)
        manager.cancel(pendingIntent)
        if (!SvitloPrefs.warn15MinEnabled(context)) return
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
        return try {
            SvitloSchedule.upcomingOutageTimestamp(JSONObject(statusJson), queue, afterTimestamp)
        } catch (_: org.json.JSONException) {
            null
        }
    }

    private fun formatKyivTime(timestamp: Long): String =
        SimpleDateFormat("HH:mm", Locale("uk", "UA")).apply {
            timeZone = TimeZone.getTimeZone("Europe/Kyiv")
        }.format(Date(timestamp))

    private fun reminderPendingIntent(context: Context, queue: String, switchAt: Long): PendingIntent {
        val intent = Intent(context, SvitloAlarmReceiver::class.java)
            .putExtra("queue", queue)
            .putExtra("switchAt", switchAt)
        return PendingIntent.getBroadcast(context, REMINDER_REQUEST_CODE, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun setTimeout(builder: Notification.Builder, durationMs: Long) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setTimeoutAfter(durationMs)
    }

    private fun notificationBuilder(context: Context, channel: String): Notification.Builder {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, channel)
        } else {
            Notification.Builder(context)
        }
    }

}
