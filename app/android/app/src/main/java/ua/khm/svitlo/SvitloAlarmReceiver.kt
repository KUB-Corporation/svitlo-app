package ua.khm.svitlo

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager

class SvitloAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val queue = intent.getStringExtra("queue") ?: SvitloPrefs.queue(context)
        val switchAt = intent.getLongExtra("switchAt", 0L)
        if (SvitloPrefs.warn15MinEnabled(context) && switchAt > 0) {
            SvitloNotificationHelper.showPreOutage(context, queue, switchAt)
        }
        WorkManager.getInstance(context).enqueue(OneTimeWorkRequestBuilder<SvitloSyncWorker>().build())
    }
}
