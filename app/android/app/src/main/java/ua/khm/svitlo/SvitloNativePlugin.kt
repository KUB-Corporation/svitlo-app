package ua.khm.svitlo

import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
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
        val liveCapsuleEnabled = call.getBoolean("liveCapsuleEnabled")
            ?: call.getBoolean("alwaysShowLiveStatus")
            ?: SvitloPrefs.liveCapsuleEnabled(context)
        val statusJson = call.getString("statusJson") ?: SvitloPrefs.statusJson(context)
        val statusText = call.getString("statusText") ?: ""
        val nextSwitch = call.getLong("nextSwitchTimestampMs") ?: 0L

        try {
            JSONObject(statusJson)
        } catch (_: org.json.JSONException) {
            call.reject("statusJson must contain valid JSON")
            return
        }

        SvitloPrefs.saveSettings(context, queue, liveCapsuleEnabled, statusJson, statusText, nextSwitch)
        SvitloNotificationHelper.planNextReminder(context, statusJson, queue)
        SvitloWidgetProvider.updateAll(context)
        SvitloNotificationHelper.updateAllNotifications(context)
        ContextCompat.startForegroundService(context, Intent(context, SvitloForegroundService::class.java))
        val needsSystemPermission = liveCapsuleEnabled && (
            !SvitloNotificationHelper.hasNotificationPermission(context) ||
                !NotificationManagerCompat.from(context).areNotificationsEnabled() ||
                (Build.VERSION.SDK_INT >= 36 &&
                    !context.getSystemService(NotificationManager::class.java).canPostPromotedNotifications())
            )
        call.resolve(
            JSObject()
                .put("saved", true)
                .put("enabled", liveCapsuleEnabled)
                .put("needsSystemPermission", needsSystemPermission)
        )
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

    @PluginMethod
    fun getLiveCapsuleStatus(call: PluginCall) {
        val supported = Build.VERSION.SDK_INT >= 36
        val enabled = if (supported) {
            context.getSystemService(NotificationManager::class.java).canPostPromotedNotifications()
        } else {
            true
        }
        call.resolve(
            JSObject()
                .put("supported", supported)
                .put("canPostPromotedNotifications", enabled)
        )
    }

    @PluginMethod
    fun openLiveCapsuleSettings(call: PluginCall) {
        val promotionSettings = Intent("android.settings.APP_NOTIFICATION_PROMOTION_SETTINGS")
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(promotionSettings)
            call.resolve(JSObject().put("opened", true))
        } catch (_: ActivityNotFoundException) {
            val appNotificationSettings = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                context.startActivity(appNotificationSettings)
                call.resolve(JSObject().put("opened", true).put("fallback", true))
            } catch (error: ActivityNotFoundException) {
                call.reject("Не вдалося відкрити системні налаштування сповіщень", error)
            }
        }
    }
}
