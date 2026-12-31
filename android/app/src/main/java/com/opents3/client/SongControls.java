package com.opents3.client;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * What the bot of the channel plays, on the lock screen and in the notifications:
 * cover, name, the line that is being sung, and the buttons. src/gui/now-playing.mjs
 * tells it. Everybody hears what is pressed here, so the button of a headset does
 * nothing: one would stop the song for all without looking.
 * All on the main thread.
 */
final class SongControls extends MediaSession.Callback {
    static final String WHAT = "what";
    private static final String TAG = "OTS3";
    private static final String CHANNEL = "song";
    private static final int ID = 2;
    private static final int COVER = 480;
    private static final long ACTIONS = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS;

    /** The song as it was told last. `since`: elapsedRealtime at which it was at `place`. */
    static final class Song {
        String key = "";
        String name = "";
        String artist = "";
        String coverKey = "";
        boolean playing;
        double duration;
        double place;
        long since;
        Bitmap cover;

        double now() {
            double at = place + (playing ? (SystemClock.elapsedRealtime() - since) / 1000.0 : 0);
            return duration > 0 ? Math.min(duration, at) : at;
        }
    }

    private final Context context;
    private final NotificationManager manager;
    private final PowerManager power;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newSingleThreadExecutor(r -> new Thread(r, "ots3-song"));
    private final Runnable turn = this::sing;
    private Song song = new Song();
    private double[] times = {};
    private String[] words = {};
    private String line = ""; // what is written under the name now
    private boolean putAway; // swept off the screen: gone until the app is opened again
    private MediaSession session;

    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent intent) {
            sing();
        }
    };

    SongControls(Context context) {
        this.context = context;
        manager = context.getSystemService(NotificationManager.class);
        power = context.getSystemService(PowerManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "正在放的歌", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("在锁屏和通知栏看歌词、切歌");
        channel.setShowBadge(false);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
        IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        context.registerReceiver(screen, filter); // only the system sends these
    }

    void end() {
        main.removeCallbacks(turn);
        try {
            context.unregisterReceiver(screen);
        } catch (IllegalArgumentException e) {
            // it never was
        }
        work.shutdownNow();
        song = new Song();
        hide();
    }

    /** The app is open again: what was swept away may come back. */
    void back() {
        if (!putAway) return;
        putAway = false;
        show();
    }

    void take(JSONObject note) {
        if ("lyrics".equals(note.optString("kind"))) {
            if (!note.optString("key").equals(song.key)) return;
            JSONArray lines = note.optJSONArray("lines");
            int count = lines == null ? 0 : lines.length();
            times = new double[count];
            words = new String[count];
            for (int i = 0; i < count; i++) {
                JSONArray one = lines.optJSONArray(i);
                times[i] = one == null ? 0 : one.optDouble(0);
                words[i] = one == null ? "" : one.optString(1);
            }
            sing();
            return;
        }
        Song next = new Song();
        next.key = note.optString("key");
        next.name = note.optString("name");
        next.artist = note.optString("artist");
        next.coverKey = note.optString("cover");
        next.playing = note.optBoolean("playing");
        next.duration = note.optDouble("duration", 0);
        next.place = note.optDouble("place", 0);
        next.since = SystemClock.elapsedRealtime() - Math.max(0, Math.min(5000, System.currentTimeMillis() - note.optLong("at")));
        boolean another = !next.key.equals(song.key);
        if (next.coverKey.equals(song.coverKey)) next.cover = song.cover;
        song = next;
        if (another) {
            times = new double[0];
            words = new String[0];
            line = "";
        }
        if (next.cover == null && !next.coverKey.isEmpty()) fetchCover(next.coverKey);
        show();
        Widgets.take(context, next);
    }

    private void fetchCover(String key) {
        work.execute(() -> {
            Bitmap cover = Faces.load("/api/song-cover?key=" + Uri.encode(key), COVER, 9000);
            if (cover != null) main.post(() -> {
                if (!key.equals(song.coverKey)) return;
                song.cover = cover;
                show();
                Widgets.take(context, song);
            });
        });
    }

    /* ---------------- buttons ---------------- */

    /** From a notification, a widget or the lock screen. */
    void press(String what) {
        if (what == null || song.key.isEmpty()) return;
        if ("hide".equals(what)) {
            putAway = true;
            hide();
            return;
        }
        boolean play = "toggle".equals(what) ? !song.playing : "play".equals(what);
        boolean turns = "toggle".equals(what) || "play".equals(what) || "pause".equals(what);
        if (!turns && !"next".equals(what) && !"prev".equals(what)) return;
        if (turns) turnTo(play); // at once, or it feels dead; the feed says how it is
        String key = song.key;
        work.execute(() -> {
            String trouble = turns ? NoticeFeed.song("play", play) : NoticeFeed.song(what, null);
            if (trouble == null) return;
            Log.w(TAG, "song: " + trouble);
            main.post(() -> {
                Toast.makeText(context, trouble, Toast.LENGTH_SHORT).show();
                if (turns && key.equals(song.key)) turnTo(!play);
            });
        });
    }

    private void turnTo(boolean play) {
        song.place = song.now();
        song.since = SystemClock.elapsedRealtime();
        song.playing = play;
        show();
        Widgets.take(context, song);
    }

    @Override
    public void onPlay() {
        press("play");
    }

    @Override
    public void onPause() {
        press("pause");
    }

    @Override
    public void onSkipToNext() {
        press("next");
    }

    @Override
    public void onSkipToPrevious() {
        press("prev");
    }

    /** The headset. */
    @Override
    public boolean onMediaButtonEvent(Intent event) {
        return true;
    }

    /* ---------------- what is seen ---------------- */

    /** The line of now, and the time of the next one. While the screen is dark nobody reads it. */
    private void sing() {
        main.removeCallbacks(turn);
        if (session == null || !power.isInteractive()) return;
        double now = song.now() + 0.15;
        int i = -1;
        while (i + 1 < times.length && times[i + 1] <= now) i++;
        String here = i >= 0 ? words[i] : "";
        if (!here.equals(line)) {
            line = here;
            write();
        }
        if (song.playing && i + 1 < times.length) main.postDelayed(turn, Math.max(300, Math.round((times[i + 1] - now) * 1000)));
    }

    private void show() {
        if (song.key.isEmpty() || putAway) {
            hide();
            return;
        }
        if (session == null) {
            session = new MediaSession(context, "TSnow");
            session.setCallback(this, main);
            session.setSessionActivity(open());
            session.setActive(true);
        }
        session.setPlaybackState(new PlaybackState.Builder().setActions(ACTIONS)
                .setState(song.playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, Math.round(song.now() * 1000), song.playing ? 1f : 0f).build());
        write();
        sing();
    }

    private void hide() {
        main.removeCallbacks(turn);
        manager.cancel(ID);
        if (session == null) return;
        session.setActive(false);
        session.release();
        session = null;
    }

    /** Android copies the words out of the session when the notification comes: so both, each time. */
    private void write() {
        String under = line.isEmpty() ? song.artist : line;
        MediaMetadata.Builder about = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, song.name)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, under)
                .putString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST, song.artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, song.duration > 0 ? Math.round(song.duration * 1000) : -1);
        if (song.cover != null) about.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, song.cover);
        session.setMetadata(about.build());
        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_snow)
                .setColor(context.getColor(R.color.accent))
                .setContentTitle(song.name)
                .setContentText(under)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setOngoing(song.playing)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setContentIntent(open())
                .setDeleteIntent(button("hide"))
                .addAction(action(R.drawable.ic_ice_prev, "上一首", "prev"))
                .addAction(action(song.playing ? R.drawable.ic_ice_pause : R.drawable.ic_ice_play, song.playing ? "暂停" : "播放", "toggle"))
                .addAction(action(R.drawable.ic_ice_next, "下一首", "next"))
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        if (song.cover != null) builder.setLargeIcon(song.cover);
        try {
            manager.notify(ID, builder.build());
        } catch (RuntimeException e) {
            Log.w(TAG, "song not shown: " + e);
        }
    }

    private Notification.Action action(int icon, String name, String what) {
        return new Notification.Action.Builder(Icon.createWithResource(context, icon), name, button(what)).build();
    }

    private PendingIntent button(String what) {
        Intent press = new Intent(context, VoiceService.class).setAction(VoiceService.ACTION_SONG).putExtra(WHAT, what)
                .setData(Uri.fromParts("song", what, null)); // or all would share one intent
        return PendingIntent.getService(context, 6, press, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** The app, at its song page: gui/ui/phone.js. */
    private PendingIntent open() {
        return PendingIntent.getActivity(context, 7, opening(context), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static Intent opening(Context context) {
        return new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(Notices.EXTRA_UID, "song").setData(Uri.fromParts("talk", "song", null));
    }
}
