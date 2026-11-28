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
        val alwaysShow = call.getBoolean("alwaysShowLiveStatus") ?: SvitloPrefs.alwaysShow(context)
        val statusJson = call.getString("statusJson") ?: SvitloPrefs.statusJson(context)
        val statusText = call.getString("statusText") ?: ""
        val nextSwitch = call.getLong("nextSwitchTimestampMs") ?: 0L

        try {
            JSONObject(statusJson)
        } catch (_: org.json.JSONException) {
            call.reject("statusJson must contain valid JSON")
            return
        }

        SvitloPrefs.saveSettings(context, queue, alwaysShow, statusJson, statusText, nextSwitch)
        SvitloNotificationHelper.planNextReminder(context, statusJson, queue)
        SvitloWidgetProvider.updateAll(context)
        if (alwaysShow) {
            ContextCompat.startForegroundService(context, Intent(context, SvitloForegroundService::class.java))
        } else {
            context.stopService(Intent(context, SvitloForegroundService::class.java))
            SvitloNotificationHelper.clearLiveStatus(context)
        }
        call.resolve(JSObject().put("saved", true))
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
