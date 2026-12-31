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
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONObject;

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
    static final String ACTION_SONG = "com.opents3.client.SONG";
    private static final String ACTION_MUTE = "com.opents3.client.MUTE";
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
    private SongControls song;
    private boolean wasThere; // the standing notification, since it was last put up
    private JSONObject state = new JSONObject(); // where we are: Alerts.status() in src/gui/alerts.mjs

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
        if (visible && running != null) running.song.back();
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
        song = new SongControls(this);
        feed = new NoticeFeed(note -> {
            switch (note.optString("kind")) {
                case "state":
                    state = note;
                    refresh();
                    Widgets.take(this, note);
                    break;
                case "song":
                case "lyrics":
                    song.take(note);
                    break;
                default:
                    notices.take(note);
            }
        });
        feed.start();
    }

    /** New words in the standing notification, unless the person has swept it away. */
    private void refresh() {
        try {
            NotificationManager nm = getSystemService(NotificationManager.class);
            boolean there = false;
            for (StatusBarNotification n : nm.getActiveNotifications()) there |= n.getId() == NOTIFICATION_ID;
            if (!there && wasThere) return;
            wasThere |= there;
            nm.notify(NOTIFICATION_ID, notification());
        } catch (RuntimeException e) {
            Log.w(TAG, "notification not changed: " + e);
        }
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
        if (intent != null && ACTION_MUTE.equals(intent.getAction())) {
            turnMicrophone();
            return START_STICKY;
        }
        if (intent != null && ACTION_SONG.equals(intent.getAction())) {
            song.press(intent.getStringExtra(SongControls.WHAT));
            return START_STICKY;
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

    private void turnMicrophone() {
        boolean mute = !state.optBoolean("muted");
        new Thread(() -> NoticeFeed.mute(mute), "ots3-mute").start(); // the feed then brings the new state
    }

    /** A button of a widget. False when nobody is there to do it. */
    static boolean press(String what) {
        if (running == null) return false;
        if ("mic".equals(what)) running.turnMicrophone();
        else running.song.press(what);
        return true;
    }

    private String title() {
        String room = state.optString("room");
        return room.isEmpty() ? getString(R.string.app_name) : room;
    }

    private String words() {
        if (sharing) return "正在共享你的屏幕";
        String server = state.optString("server");
        switch (state.optString("phase")) {
            case "connected":
                return state.optInt("people") + " 人，" + (!state.optBoolean("talking") ? "语音没开，" : state.optBoolean("muted") ? "麦克风关着，" : "") + server;
            case "reconnecting":
                return "断线了，正在重连 " + server;
            case "connecting":
                return "正在连接 " + server;
            default:
                return "没有连接服务器";
        }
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
                .setSmallIcon(R.drawable.ic_stat_snow)
                .setColor(getColor(R.color.accent))
                .setContentTitle(title())
                .setContentText(words())
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setOngoing(true)
                .setContentIntent(open);
        if ("connected".equals(state.optString("phase")) && state.optBoolean("talking")) {
            PendingIntent mute = PendingIntent.getService(this, 5,
                    new Intent(this, VoiceService.class).setAction(ACTION_MUTE),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            builder.addAction(new Notification.Action.Builder(null, state.optBoolean("muted") ? "开麦" : "闭麦", mute).build());
        }
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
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
        wasThere = false;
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
            Widgets.asleep(this);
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
        if (song != null) song.end();
        Widgets.asleep(this);
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
