package ua.khm.svitlo

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONObject

class SvitloWidgetProvider : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_REFRESH) {
            WorkManager.getInstance(context).enqueue(OneTimeWorkRequestBuilder<SvitloSyncWorker>().build())
            updateAll(context)
        }
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, widgetIds: IntArray) {
        widgetIds.forEach { id -> render(context, manager, id) }
    }

    private fun render(context: Context, manager: AppWidgetManager, id: Int) {
        val views = RemoteViews(context.packageName, R.layout.widget_svitlo)
        val queue = SvitloPrefs.queue(context)
        val state = SvitloPrefs.prefs(context).getString(SvitloPrefs.KEY_STATUS_TEXT, "Немає даних") ?: "Немає даних"
        val next = nextEvent(context, queue)
        views.setTextViewText(R.id.widget_queue, "Черга $queue")
        views.setTextViewText(R.id.widget_status, state)
        views.setTextViewText(R.id.widget_next, next)
        val refresh = PendingIntent.getBroadcast(
            context,
            id,
            Intent(context, SvitloWidgetProvider::class.java).setAction(ACTION_REFRESH),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        views.setOnClickPendingIntent(R.id.widget_refresh, refresh)
        val open = PendingIntent.getActivity(
            context,
            id + 1000,
            Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        views.setOnClickPendingIntent(R.id.widget_root, open)
        manager.updateAppWidget(id, views)
    }

    private fun nextEvent(context: Context, queue: String): String {
        val root = try {
            JSONObject(SvitloPrefs.statusJson(context))
        } catch (_: org.json.JSONException) {
            null
        } ?: return "Графік не опубліковано"
        if (root.optString("sourceStatus") in listOf("fallback_empty", "mock")) return "Графік не опубліковано"
        val data = root.optJSONObject("queues")?.optJSONObject(queue) ?: return "Графік не опубліковано"
        val next = data.optString("nextChangeAt")
        if (next.isEmpty()) return "Наступну зміну не заплановано"
        val action = if (data.optBoolean("isLightOn")) "Вимкнуть" else "Увімкнуть"
        return "$action о $next"
    }

    companion object {
        const val ACTION_REFRESH = "ua.khm.svitlo.WIDGET_REFRESH"

        fun updateAll(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, SvitloWidgetProvider::class.java))
            if (ids.isNotEmpty()) SvitloWidgetProvider().onUpdate(context, manager, ids)
        }
    }
}
