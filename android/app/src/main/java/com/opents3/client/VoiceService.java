package com.opents3.client;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.Process;
import android.util.Log;

/**
 * Foreground service that keeps the process (Node backend + WebView audio) alive
 * with the screen off or the app in the background, and offers a "退出" action.
 * It also shows what arrives meanwhile: Notices.java.
 */
public class VoiceService extends Service {
    private static final String TAG = "OTS3";
    private static final String CHANNEL = "voice";
    static final String ACTION_REPLY = "com.opents3.client.REPLY";
    private static final String ACTION_QUIT = "com.opents3.client.QUIT";
    private static final String ACTION_STOP_SHARING = "com.opents3.client.STOP_SHARING";
    private static final int NOTIFICATION_ID = 1;

    // All on the main thread.
    private static VoiceService running;
    private static boolean sharing; // the screen
    private static Runnable whenShown;
    private static boolean inFront; // the app can be seen
    private static boolean outdated; // Android still thinks that the screen is shared

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock[] wifiLocks;
    private NoticeFeed feed;

    static boolean isRunning() {
        return running != null;
    }

    static void start(Context context) {
        Intent intent = new Intent(context, VoiceService.class);
        try {
            context.startForegroundService(intent);
        } catch (Exception e) {
            Log.w(TAG, "foreground service not started: " + e);
        }
    }

    /** The notification says so, and `then` runs once Android knows it: it must, before it hands out the picture. */
    static void setSharing(Context context, boolean on, Runnable then) {
        sharing = on;
        if (running == null) {
            whenShown = then;
            start(context);
            return;
        }
        if (on || inFront) {
            running.startInForeground();
        } else {
            // From behind another app Android refuses a new start with the microphone.
            // The words can be changed at any time, the rest when we are back.
            running.getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, running.notification());
            outdated = true;
        }
        if (then != null) then.run();
    }

    static void setInFront(boolean visible) {
        inFront = visible;
        Notices.setInFront(visible);
        if (visible) Background.end();
        else Background.begin();
        if (!visible || !outdated || running == null) return;
        outdated = false;
        running.startInForeground();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        Notices notices = Notices.get(this);
        feed = new NoticeFeed(notices::take);
        feed.start();
    }

    /** What was typed into a banner. */
    private void reply(Intent intent) {
        Bundle typed = RemoteInput.getResultsFromIntent(intent);
        CharSequence text = typed == null ? null : typed.getCharSequence(Notices.REPLY_TEXT);
        String uid = intent.getStringExtra(Notices.EXTRA_UID);
        if (uid == null || text == null || text.toString().trim().isEmpty()) return;
        String message = text.toString().trim();
        new Thread(() -> {
            boolean sent = NoticeFeed.send(uid, message);
            new Handler(Looper.getMainLooper()).post(() -> Notices.get(this).answered(uid, message, sent));
        }, "ots3-reply").start();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_QUIT.equals(intent.getAction())) {
            quit();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_STOP_SHARING.equals(intent.getAction())) {
            ScreenShare.stopCurrent();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_REPLY.equals(intent.getAction())) {
            reply(intent);
            return START_STICKY;
        }
        // Android ended the app for its memory and brings the service back: the
        // backend then connects to the last server by itself.
        if (intent == null) NodeRuntime.start(this, null);
        startInForeground();
        acquireLocks();
        Runnable then = whenShown;
        whenShown = null;
        if (then != null) then.run();
        return START_STICKY;
    }

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "语音连接", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("保持 TeamSpeak 语音在后台和锁屏时运行");
        nm.createNotificationChannel(channel);

        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent quit = PendingIntent.getService(this, 1,
                new Intent(this, VoiceService.class).setAction(ACTION_QUIT),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_voice)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(sharing ? "正在共享你的屏幕" : "语音客户端运行中")
                .setOngoing(true)
                .setContentIntent(open);
        if (sharing) {
            PendingIntent stop = PendingIntent.getService(this, 2,
                    new Intent(this, VoiceService.class).setAction(ACTION_STOP_SHARING),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            builder.addAction(new Notification.Action.Builder(null, "停止共享", stop).build());
        }
        return builder.addAction(new Notification.Action.Builder(null, "退出", quit).build()).build();
    }

    private void startInForeground() {
        Notification notification = notification();
        boolean mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
                if (mic) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                if (sharing) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
                startForeground(NOTIFICATION_ID, notification, type);
            } else if (Build.VERSION.SDK_INT == 29 && sharing) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            // e.g. started from the background on Android 12+: keep running without foreground status.
            Log.w(TAG, "startForeground failed: " + e);
        }
    }

    private void acquireLocks() {
        if (wakeLock == null) {
            PowerManager pm = getSystemService(PowerManager.class);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ots3:voice");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire();
        }
        if (wifiLocks == null) {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                // Low latency only counts while the app is in front with the screen on;
                // the other one keeps Wi-Fi awake behind a game or in the pocket.
                WifiManager.WifiLock steady = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "ots3:voice");
                wifiLocks = Build.VERSION.SDK_INT >= 29
                        ? new WifiManager.WifiLock[] {steady, wm.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "ots3:voice-fast")}
                        : new WifiManager.WifiLock[] {steady};
                for (WifiManager.WifiLock lock : wifiLocks) {
                    lock.setReferenceCounted(false);
                    lock.acquire();
                }
            }
        }
    }

    private void releaseLocks() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLocks != null) for (WifiManager.WifiLock lock : wifiLocks) if (lock.isHeld()) lock.release();
        wakeLock = null;
        wifiLocks = null;
    }

    /** Leave the server cleanly, then end the whole process (Node cannot be restarted in-process). */
    private void quit() {
        new Thread(() -> {
            NodeRuntime.requestDisconnect(this);
            releaseLocks();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            Process.killProcess(Process.myPid());
        }, "ots3-quit").start();
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        if (feed != null) feed.end();
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
