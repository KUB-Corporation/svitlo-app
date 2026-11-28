package ua.khm.svitlo

import android.content.Context

object SvitloPrefs {
    const val FILE = "svitlo_settings"
    const val KEY_QUEUE = "queue"
    const val KEY_WARN_15_MIN = "warn_15_min_enabled"
    const val KEY_STATUS = "status_json"
    const val KEY_STATUS_TEXT = "status_text"
    const val KEY_NEXT_SWITCH = "next_switch_timestamp"
    const val KEY_LAST_SYNC = "last_sync_json"

    fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    fun queue(context: Context) = prefs(context).getString(KEY_QUEUE, "1.1") ?: "1.1"
    fun warn15MinEnabled(context: Context) = prefs(context).getBoolean(KEY_WARN_15_MIN, true)
    fun statusJson(context: Context) = prefs(context).getString(KEY_STATUS, "{}") ?: "{}"

    fun saveSettings(context: Context, queue: String, warn15MinEnabled: Boolean, json: String, status: String, nextSwitch: Long) {
        prefs(context).edit()
            .putString(KEY_QUEUE, queue)
            .putBoolean(KEY_WARN_15_MIN, warn15MinEnabled)
            .putString(KEY_STATUS, json)
            .putString(KEY_STATUS_TEXT, status)
            .putLong(KEY_NEXT_SWITCH, nextSwitch)
            .apply()
    }
}
