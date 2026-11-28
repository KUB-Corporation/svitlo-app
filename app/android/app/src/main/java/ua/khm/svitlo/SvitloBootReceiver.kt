package ua.khm.svitlo

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager

class SvitloBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == SvitloNotificationHelper.ACTION_REPOST_ONGOING) {
            SvitloNotificationHelper.updateAllNotifications(context)
            return
        }
        val manager = WorkManager.getInstance(context)
        SvitloSyncWorker.schedulePeriodic(context)
        manager.enqueue(OneTimeWorkRequestBuilder<SvitloSyncWorker>().build())
        SvitloNotificationHelper.showLiveStatus(context)
        SvitloNotificationHelper.planNextReminder(context, SvitloPrefs.statusJson(context), SvitloPrefs.queue(context))
    }
}
