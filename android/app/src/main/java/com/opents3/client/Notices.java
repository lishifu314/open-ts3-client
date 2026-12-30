package com.opents3.client;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.util.Log;

import java.util.HashSet;
import java.util.Set;

/** Private messages and pokes while the app is in the background. A tap opens that conversation. */
final class Notices {
    static final String EXTRA_UID = "com.opents3.client.UID";
    private static final String TAG = "OTS3";
    private static final String CHANNEL = "messages";
    private static final int ID = 2; // 1 is the running service

    private final Activity activity;
    private final NotificationManager manager;
    private final Set<String> shown = new HashSet<>();

    Notices(Activity activity) {
        this.activity = activity;
        manager = activity.getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "私聊和戳一下", NotificationManager.IMPORTANCE_HIGH);
        channel.setSound(null, null); // the page plays its own sound, with its own volume
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }

    void show(String title, String text, String uid) {
        String tag = uid == null || uid.isEmpty() ? "app" : uid;
        Intent open = new Intent(activity, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(EXTRA_UID, uid);
        PendingIntent tap = PendingIntent.getActivity(activity, tag.hashCode(), open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        try {
            manager.notify(tag, ID, new Notification.Builder(activity, CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_voice)
                    .setColor(activity.getColor(R.color.accent))
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new Notification.BigTextStyle().bigText(text))
                    .setCategory(Notification.CATEGORY_MESSAGE)
                    .setContentIntent(tap)
                    .setAutoCancel(true)
                    .build());
            shown.add(tag);
        } catch (Exception e) {
            Log.w(TAG, "notification not shown: " + e);
        }
    }

    /** Back in the app: they are seen. */
    void clear() {
        for (String tag : shown) manager.cancel(tag, ID);
        shown.clear();
    }
}
