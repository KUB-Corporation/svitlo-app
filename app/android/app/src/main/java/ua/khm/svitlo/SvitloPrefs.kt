package ua.khm.svitlo

import android.content.Context

object SvitloPrefs {
    const val FILE = "svitlo_settings"
    const val KEY_QUEUE = "queue"
    const val KEY_LIVE = "live_capsule_enabled"
    const val KEY_STATUS = "status_json"
    const val KEY_STATUS_TEXT = "status_text"
    const val KEY_NEXT_SWITCH = "next_switch_timestamp"
    const val KEY_LAST_SYNC = "last_sync_json"

    fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    fun queue(context: Context) = prefs(context).getString(KEY_QUEUE, "1.1") ?: "1.1"
    fun liveCapsuleEnabled(context: Context) = prefs(context).getBoolean(
        KEY_LIVE,
        prefs(context).getBoolean("always_show_live_status", true)
    )
    fun statusJson(context: Context) = prefs(context).getString(KEY_STATUS, "{}") ?: "{}"

    fun saveSettings(context: Context, queue: String, live: Boolean, json: String, status: String, nextSwitch: Long) {
        prefs(context).edit()
            .putString(KEY_QUEUE, queue)
            .putBoolean(KEY_LIVE, live)
            .putString(KEY_STATUS, json)
            .putString(KEY_STATUS_TEXT, status)
            .putLong(KEY_NEXT_SWITCH, nextSwitch)
            .apply()
    }
}
