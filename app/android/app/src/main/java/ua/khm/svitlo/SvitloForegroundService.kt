package ua.khm.svitlo

import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder

class SvitloForegroundService : Service() {
    override fun onCreate() {
        super.onCreate()
        SvitloNotificationHelper.createChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!SvitloPrefs.alwaysShow(this)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                stopForeground(true)
            }
            stopSelf(startId)
            return START_NOT_STICKY
        }
        startForeground(SvitloNotificationHelper.LIVE_NOTIFICATION_ID, SvitloNotificationHelper.liveStatus(this))
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
