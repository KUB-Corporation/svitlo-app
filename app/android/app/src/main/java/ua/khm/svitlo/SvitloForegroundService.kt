package ua.khm.svitlo

import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.IBinder

class SvitloForegroundService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val refreshLiveStatus = object : Runnable {
        override fun run() {
            if (!SvitloPrefs.alwaysShow(this@SvitloForegroundService)) {
                stopSelf()
                return
            }
            getSystemService(android.app.NotificationManager::class.java)
                .notify(SvitloNotificationHelper.LIVE_NOTIFICATION_ID, SvitloNotificationHelper.liveStatus(this@SvitloForegroundService))
            handler.postDelayed(this, 60_000L)
        }
    }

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
