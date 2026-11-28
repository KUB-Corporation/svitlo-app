package ua.khm.svitlo

import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.IBinder

class SvitloForegroundService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val refreshLiveStatus = object : Runnable {
        override fun run() {
            SvitloNotificationHelper.updateAllNotifications(this@SvitloForegroundService)
            handler.postDelayed(this, 60_000L)
        }
    }

    override fun onCreate() {
        super.onCreate()
        SvitloNotificationHelper.createChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(SvitloNotificationHelper.LIVE_NOTIFICATION_ID, SvitloNotificationHelper.liveStatus(this))
        SvitloNotificationHelper.updateAllNotifications(this)
        handler.removeCallbacks(refreshLiveStatus)
        handler.postDelayed(refreshLiveStatus, 60_000L)
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(refreshLiveStatus)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
