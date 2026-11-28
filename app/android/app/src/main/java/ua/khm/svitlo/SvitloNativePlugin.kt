package ua.khm.svitlo

import android.content.Intent
import androidx.core.content.ContextCompat
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

@CapacitorPlugin(name = "SvitloNative")
class SvitloNativePlugin : Plugin() {
    @PluginMethod
    fun setSettings(call: PluginCall) {
        val queue = call.getString("queue") ?: SvitloPrefs.queue(context)
        val warn15MinEnabled = call.getBoolean("warn15MinEnabled")
            ?: SvitloPrefs.warn15MinEnabled(context)
        val statusJson = call.getString("statusJson") ?: SvitloPrefs.statusJson(context)
        val statusText = call.getString("statusText") ?: ""
        val nextSwitch = call.getLong("nextSwitchTimestampMs") ?: 0L

        try {
            JSONObject(statusJson)
        } catch (_: org.json.JSONException) {
            call.reject("statusJson must contain valid JSON")
            return
        }

        SvitloPrefs.saveSettings(context, queue, warn15MinEnabled, statusJson, statusText, nextSwitch)
        SvitloNotificationHelper.planNextReminder(context, statusJson, queue)
        SvitloWidgetProvider.updateAll(context)
        SvitloNotificationHelper.updateAllNotifications(context)
        ContextCompat.startForegroundService(context, Intent(context, SvitloForegroundService::class.java))
        call.resolve(JSObject().put("saved", true).put("warn15MinEnabled", warn15MinEnabled))
    }

    @PluginMethod
    fun syncNow(call: PluginCall) {
        WorkManager.getInstance(context).enqueue(OneTimeWorkRequestBuilder<SvitloSyncWorker>().build())
        call.resolve(JSObject().put("queued", true))
    }

    @PluginMethod
    fun refreshWidget(call: PluginCall) {
        SvitloWidgetProvider.updateAll(context)
        call.resolve(JSObject().put("updated", true))
    }
}
