package com.opents3.client;

import android.annotation.TargetApi;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.app.RemoteInput;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.service.notification.StatusBarNotification;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Iterator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Messages, pokes and calls while the app is in the background, as banners. A
 * tap opens the conversation, and one can answer right there. What is worth
 * telling is decided in src/gui/alerts.mjs.
 *
 * They come on two ways, from the service (NoticeFeed.java) and from the page,
 * because either may be asleep; each is shown once. What became of them is
 * remembered, so that the page can say where a missing one got stuck. All on
 * the main thread, but for report().
 */
final class Notices {
    static final String EXTRA_UID = "com.opents3.client.UID";
    static final String REPLY_TEXT = "text";
    static final String TALK = "talk";
    private static final String ROOM = "room";
    private static final String QUIET = "quiet";
    private static final String STATE = "state";
    private static final String TAG = "OTS3";
    private static final String APP = "app"; // the tag of what belongs to no conversation
    private static final int ID = 2; // 1 is the running service
    private static final int KEPT = 7;

    private static final class Line {
        final String who; // null: ourselves
        final String text;
        final long at;
        String uid = "";
        Bitmap face;
        String sticker = ""; // one of ours, by the name of its file

        Line(String who, String text, long at) {
            this.who = who;
            this.text = text;
            this.at = at;
        }
    }

    private static final class Talk {
        final Deque<Line> lines = new ArrayDeque<>();
        String room = "";
        String channel = TALK;
    }

    private static Notices only;
    private static volatile boolean inFront; // the app can be seen: the page shows them itself

    private final Context context;
    private final NotificationManager manager;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService faces = Executors.newSingleThreadExecutor(); // one after the other, so that nothing overtakes
    private final Map<String, Talk> shown = new HashMap<>(); // unique id, or "#" for our channel
    private final Map<Integer, String> heard = new LinkedHashMap<>(); // the last ones: number -> what became of it
    private String trouble = ""; // why Android did not take the last one
    private long testAt;
    private String test = ""; // what became of the last test

    static synchronized Notices get(Context context) {
        if (only == null) only = new Notices(context.getApplicationContext());
        return only;
    }

    static boolean isInFront() { return inFront; }

    static void setInFront(boolean visible) {
        inFront = visible;
        if (visible && only != null) only.clear();
    }

    private Notices(Context context) {
        this.context = context;
        manager = context.getSystemService(NotificationManager.class);
        manager.deleteNotificationChannel("messages"); // until 0.7.0
        channel(TALK, "私聊、戳一下和叫你", NotificationManager.IMPORTANCE_HIGH, true);
        channel(ROOM, "频道里的消息", NotificationManager.IMPORTANCE_HIGH, true);
        channel(QUIET, "没有声音的消息（提示音关掉时）", NotificationManager.IMPORTANCE_HIGH, false);
        channel(STATE, "断线提醒", NotificationManager.IMPORTANCE_DEFAULT, false);
    }

    private void channel(String id, String name, int importance, boolean loud) {
        NotificationChannel channel = new NotificationChannel(id, name, importance);
        if (!loud) channel.setSound(null, null);
        channel.enableVibration(loud);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(channel);
    }

    /** One notice from the backend, on either way. */
    void take(JSONObject n) {
        int number = n.optInt("id");
        boolean isTest = "test".equals(n.optString("kind"));
        synchronized (this) {
            if (number == 0 || heard.containsKey(number)) return;
            while (heard.size() >= 60) heard.remove(heard.keySet().iterator().next());
            heard.put(number, "");
            if (isTest) testAt = System.currentTimeMillis();
        }
        if ("recalled".equals(n.optString("kind"))) {
            main.post(() -> takeBack(n));
            return;
        }
        if (inFront) {
            became(number, isTest, "front");
            return;
        }
        faces.execute(() -> {
            Bitmap face = null;
            try {
                face = Faces.of(n.optString("face"), n.optString("avatar"), n.optString("nick", n.optString("who")));
            } catch (Throwable e) { // a message without a picture is still a message
                Log.w(TAG, "no face", e);
            }
            Bitmap found = face;
            main.post(() -> give(n, found, number, isTest));
        });
    }

    private void give(JSONObject n, Bitmap face, int number, boolean isTest) {
        if (inFront) {
            became(number, isTest, "front");
            return;
        }
        trouble = "";
        String tag;
        try {
            tag = show(n, face);
        } catch (Exception e) {
            Log.w(TAG, "notification not shown", e);
            trouble = String.valueOf(e);
            became(number, isTest, "error");
            return;
        }
        became(number, isTest, "given");
        // Android takes it without a word also when it does not show it.
        main.postDelayed(() -> became(number, isTest, there(tag) ? "shown" : inFront ? "front" : "hidden"), 900);
    }

    private synchronized void became(int number, boolean isTest, String what) {
        heard.put(number, what);
        if (isTest) test = what;
    }

    private boolean there(String tag) {
        for (StatusBarNotification n : manager.getActiveNotifications()) if (tag.equals(n.getTag())) return true;
        return false;
    }

    /** For PhoneSettings.state(). */
    synchronized JSONObject report() throws JSONException {
        JSONObject counts = new JSONObject();
        for (String what : heard.values()) counts.put(what, counts.optInt(what) + 1);
        return new JSONObject().put("counts", counts).put("trouble", trouble).put("test", test).put("testAt", testAt);
    }

    private String show(JSONObject n, Bitmap face) {
        String uid = n.optString("uid");
        String text = n.optString("text");
        boolean quiet = n.optBoolean("quiet");
        if (uid.isEmpty()) {
            boolean loud = "test".equals(n.optString("kind"));
            Notification.Builder own = builder(loud ? quiet ? QUIET : TALK : STATE, "").setContentTitle(n.optString("title")).setContentText(text);
            if (loud) own.setLargeIcon(BitmapFactory.decodeResource(context.getResources(), sticker("yay")));
            manager.notify(APP, ID, own.build());
            return APP;
        }
        Talk talk = shown.get(uid);
        if (talk == null) shown.put(uid, talk = new Talk());
        talk.room = n.optString("room");
        talk.channel = quiet ? QUIET : "channel".equals(n.optString("kind")) ? ROOM : TALK;
        String who = n.optString("who");
        if ("poke".equals(n.optString("kind"))) text = text.isEmpty() ? "戳了你一下" : "戳了你一下：" + text;
        Line line = new Line(who.isEmpty() ? n.optString("title") : who, text.isEmpty() ? " " : text, n.optLong("at", System.currentTimeMillis()));
        line.uid = n.optString("face");
        line.face = face;
        line.sticker = n.optString("sticker");
        add(talk, line);
        draw(uid, talk, false);
        return uid;
    }

    /** Whoever wrote it took it back: then it must not go on standing on the lock screen. */
    private void takeBack(JSONObject n) {
        String uid = n.optString("uid");
        Talk talk = shown.get(uid);
        if (talk == null) return;
        Deque<Line> kept = new ArrayDeque<>();
        boolean found = false;
        for (Iterator<Line> from = talk.lines.descendingIterator(); from.hasNext(); ) { // of two alike the later one
            Line line = from.next();
            if (!found && line.who != null && line.text.equals(n.optString("text")) && line.uid.equals(n.optString("face"))) {
                found = true;
                Line gone = new Line(line.who, "撤回了一条消息", line.at);
                gone.uid = line.uid;
                gone.face = line.face;
                line = gone;
            }
            kept.addFirst(line);
        }
        if (!found) return;
        talk.lines.clear();
        talk.lines.addAll(kept);
        boolean there = false; // wiped away already: then it stays away
        for (StatusBarNotification one : manager.getActiveNotifications()) there |= uid.equals(one.getTag());
        if (!there) return;
        try {
            draw(uid, talk, true);
        } catch (RuntimeException e) {
            Log.w(TAG, "taken back, but still shown", e);
        }
    }

    /** Our own answer goes under the message; without it Android keeps turning its wheel. */
    void answered(String uid, String text, boolean sent) {
        Talk talk = shown.get(uid);
        if (talk == null) shown.put(uid, talk = new Talk());
        add(talk, new Line(null, sent ? text : "没发出去：" + text, System.currentTimeMillis()));
        try {
            draw(uid, talk, true);
        } catch (Exception e) {
            Log.w(TAG, "answer not shown: " + e);
        }
    }

    private static void add(Talk talk, Line line) {
        talk.lines.add(line);
        while (talk.lines.size() > KEPT) talk.lines.poll();
    }

    /** The number of its picture in res/drawable-nodpi, or 0: scripts/make-notice-stickers.py. */
    private int sticker(String name) {
        return name.matches("[a-z]{2,20}") ? context.getResources().getIdentifier("sticker_" + name, "drawable", context.getPackageName()) : 0;
    }

    /** What was said, with faces and stickers. */
    @SuppressWarnings("deprecation") // the newer ones need Android 9
    private Notification.MessagingStyle style(String uid, Talk talk) {
        boolean room = "#".equals(uid);
        if (Build.VERSION.SDK_INT < 28) {
            Notification.MessagingStyle old = new Notification.MessagingStyle("我");
            for (Line line : talk.lines) old.addMessage(line.text, line.at, line.who);
            return room ? old.setConversationTitle(talk.room) : old;
        }
        Notification.MessagingStyle style = new Notification.MessagingStyle(new Person.Builder().setName("我").build());
        for (Line line : talk.lines) {
            Notification.MessagingStyle.Message message = new Notification.MessagingStyle.Message(line.text, line.at, line.who == null ? null : person(line));
            int picture = sticker(line.sticker);
            if (picture != 0) message.setData("image/webp", Uri.parse("android.resource://" + context.getPackageName() + "/" + picture));
            style.addMessage(message);
        }
        if (room) style.setConversationTitle(talk.room).setGroupConversation(true);
        return style;
    }

    @TargetApi(28)
    private static Person person(Line line) {
        Person.Builder who = new Person.Builder().setName(line.who).setKey(line.uid.isEmpty() ? line.who : line.uid);
        if (line.face != null) who.setIcon(Icon.createWithBitmap(line.face));
        return who.build();
    }

    /**
     * From Android 11 on, a notification that belongs to a "conversation" of the
     * phone shows its face large, as other messengers do. It also puts the last
     * ones into the menu of the app's icon.
     */
    private boolean conversation(String uid, Talk talk, Line last, Bitmap face, Intent open) {
        if (Build.VERSION.SDK_INT < 30 || face == null) return false;
        boolean room = "#".equals(uid);
        String name = room ? talk.room : last == null ? "" : last.who;
        if (name.isEmpty()) return false;
        try {
            ShortcutInfo.Builder about = new ShortcutInfo.Builder(context, uid).setLongLived(true).setShortLabel(name)
                    .setIcon(Icon.createWithBitmap(face)).setIntent(new Intent(open).setAction(Intent.ACTION_VIEW));
            if (!room) about.setPerson(person(last));
            context.getSystemService(ShortcutManager.class).pushDynamicShortcut(about.build());
            return true;
        } catch (RuntimeException e) { // too many at once, or not on this phone
            Log.d(TAG, "no conversation: " + e);
            return false;
        }
    }

    private void draw(String uid, Talk talk, boolean silently) {
        boolean room = "#".equals(uid);
        Line last = null;
        for (Line line : talk.lines) if (line.who != null) last = line;
        Bitmap face = room ? Faces.room(context) : last == null ? null : last.face;
        RemoteInput input = new RemoteInput.Builder(REPLY_TEXT).setLabel("回复").build();
        Intent reply = new Intent(context, VoiceService.class).setAction(VoiceService.ACTION_REPLY).putExtra(EXTRA_UID, uid)
                .setData(Uri.fromParts("talk", uid, null)); // or two conversations would share one intent
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        Notification.Builder builder = builder(talk.channel, uid);
        if (conversation(uid, talk, last, face, opening(uid))) builder.setShortcutId(uid);
        else if (face != null) builder.setLargeIcon(face);
        manager.notify(uid, ID, builder
                .setStyle(style(uid, talk))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setOnlyAlertOnce(silently)
                .addAction(new Notification.Action.Builder(null, "回复", PendingIntent.getService(context, 3, reply, flags))
                        .addRemoteInput(input).build())
                .build());
    }

    /** Opens the app at this conversation. */
    private Intent opening(String uid) {
        return new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(EXTRA_UID, uid).setData(Uri.fromParts("talk", uid, null));
    }

    private Notification.Builder builder(String channel, String uid) {
        return new Notification.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_stat_snow)
                .setColor(context.getColor(R.color.accent))
                .setAutoCancel(true)
                .setShowWhen(true)
                .setContentIntent(PendingIntent.getActivity(context, 4, opening(uid), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
    }

    /** Back in the app: they are seen. */
    void clear() {
        for (String uid : shown.keySet()) manager.cancel(uid, ID);
        manager.cancel(APP, ID);
        shown.clear();
    }

    /** Whether messages may come down from the top of the screen, as far as Android tells. */
    static boolean banners(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel talk = manager.getNotificationChannel(TALK);
        return manager.areNotificationsEnabled() && (talk == null || talk.getImportance() >= NotificationManager.IMPORTANCE_HIGH);
    }
}
