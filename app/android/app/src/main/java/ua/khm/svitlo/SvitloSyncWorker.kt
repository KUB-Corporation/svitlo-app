package ua.khm.svitlo

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.WorkManager
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

class SvitloSyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val urls = listOf(
            "https://kub-corporation.github.io/svitlo-app/status.json",
            "https://raw.githubusercontent.com/KUB-Corporation/svitlo-app/main/docs/status.json"
        )
        var jsonText: String? = null
        for (url in urls) {
            try {
                jsonText = download(url)
                break
            } catch (_: IOException) {
                continue
            }
        }
        if (jsonText == null) return Result.retry()

        val parsed = try {
            JSONObject(jsonText)
        } catch (_: JSONException) {
            return Result.failure()
        }
        val queue = SvitloPrefs.queue(applicationContext)
        val prefs = SvitloPrefs.prefs(applicationContext)
        val newQueue = parsed.optJSONObject("queues")?.optJSONObject(queue)
        if (newQueue == null) return Result.failure()
        val oldJson = prefs.getString(SvitloPrefs.KEY_LAST_SYNC, null)
        var scheduleChanged = false
        if (oldJson != null) {
            try {
                scheduleChanged = changed(JSONObject(oldJson), parsed, queue)
            } catch (_: JSONException) {
                return Result.failure()
            }
        }

        val statusJson = parsed.toString()
        prefs.edit().putString(SvitloPrefs.KEY_STATUS, statusJson).putString(SvitloPrefs.KEY_LAST_SYNC, statusJson).apply()
        SvitloNotificationHelper.updateSnapshot(applicationContext, statusJson, queue)
        SvitloNotificationHelper.planNextReminder(applicationContext, statusJson, queue)
        if (scheduleChanged) SvitloNotificationHelper.showScheduleChanged(applicationContext, queue)
        SvitloWidgetProvider.updateAll(applicationContext)
        SvitloNotificationHelper.showLiveStatus(applicationContext)
        return Result.success()
    }

    private fun changed(oldRoot: JSONObject, newRoot: JSONObject, queue: String): Boolean {
        return listOf("today", "tomorrow").any { day ->
            val oldDay = intervals(oldRoot, queue, day)?.toString() ?: "[]"
            val newDay = intervals(newRoot, queue, day)?.toString() ?: "[]"
            oldDay != newDay
        }
    }

    private fun intervals(root: JSONObject, queue: String, day: String) =
        if (day == "today") {
            root.optJSONObject("queues")?.optJSONObject(queue)?.optJSONArray("timeline")
                ?: root.optJSONObject("queues")?.optJSONObject(queue)?.optJSONObject(day)?.optJSONArray("intervals")
        } else {
            root.optJSONObject("tomorrow")?.optJSONObject("queues")?.optJSONArray(queue)
                ?: root.optJSONObject("queues")?.optJSONObject(queue)?.optJSONObject(day)?.optJSONArray("intervals")
        }

    @Throws(IOException::class)
    private fun download(url: String): String {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = 12000
        connection.readTimeout = 12000
        connection.setRequestProperty("User-Agent", "Svitlo-Android/1.0")
        connection.setRequestProperty("Cache-Control", "no-cache")
        try {
            if (connection.responseCode !in 200..299) throw IOException("HTTP ${connection.responseCode}")
            return connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        fun schedulePeriodic(context: Context) {
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
            val periodic = PeriodicWorkRequestBuilder<SvitloSyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "svitlo-schedule-sync",
                ExistingPeriodicWorkPolicy.UPDATE,
                periodic
            )
        }
    }
}
