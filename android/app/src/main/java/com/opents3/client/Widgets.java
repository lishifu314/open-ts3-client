package com.opents3.client;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The home screen: who is in our channel and what plays there, in three sizes.
 * It is drawn anew when VoiceService hears that something changed. When the app
 * does not run, it only offers to open it.
 */
final class Widgets {
    private static final String TAG = "OTS3";
    private static final String PRESS = "com.opents3.client.WIDGET_PRESS";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor(r -> new Thread(r, "ots3-widgets"));

    // On the main thread. Null state: asleep.
    private static JSONObject state;
    private static SongControls.Song song;
    private static Runnable waiting;

    private Widgets() {}

    /** What each of them has. */
    public abstract static class One extends AppWidgetProvider {
        @Override
        public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
            if (!VoiceService.isRunning()) state = null;
            changed(context);
        }

        @Override
        public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
            changed(context);
        }

        @Override
        public void onReceive(Context context, Intent intent) {
            if (!PRESS.equals(intent.getAction())) super.onReceive(context, intent);
            else if (!VoiceService.press(intent.getStringExtra(SongControls.WHAT))) asleep(context);
        }
    }

    public static final class Wide extends One {}

    public static final class Strip extends One {}

    public static final class Small extends One {}

    static boolean pin(Context context, String kind) {
        Class<?> one = "wide".equals(kind) ? Wide.class : "strip".equals(kind) ? Strip.class : Small.class;
        try {
            AppWidgetManager manager = context.getSystemService(AppWidgetManager.class);
            return manager != null && manager.isRequestPinAppWidgetSupported() && manager.requestPinAppWidget(new ComponentName(context, one), null, null);
        } catch (RuntimeException e) {
            Log.w(TAG, "widget not offered: " + e);
            return false;
        }
    }

    /** Alerts.status() in src/gui/alerts.mjs. */
    static void take(Context context, JSONObject now) {
        state = now;
        changed(context);
    }

    static void take(Context context, SongControls.Song now) {
        song = now.key.isEmpty() ? null : now;
        changed(context);
    }

    /** The app ends: at once, for the process may be gone in a moment. */
    static void asleep(Context context) {
        MAIN.post(() -> {
            state = null;
            song = null;
        });
        Context app = context.getApplicationContext();
        try {
            draw(app, new Look(null, null));
        } catch (RuntimeException e) {
            Log.w(TAG, "widgets: " + e);
        }
    }

    private static void changed(Context context) {
        Context app = context.getApplicationContext();
        if (waiting != null) MAIN.removeCallbacks(waiting);
        waiting = () -> {
            waiting = null;
            Look look = new Look(state, song);
            WORK.execute(() -> {
                try {
                    draw(app, look);
                } catch (RuntimeException e) {
                    Log.w(TAG, "widgets: " + e);
                }
            });
        };
        MAIN.postDelayed(waiting, 80); // several things often change together
    }

    /** What there is to see, taken at one moment. */
    private static final class Look {
        final boolean awake;
        final boolean there; // in a channel
        final boolean talking;
        final boolean muted;
        final int people;
        final String room;
        final String server;
        final List<String[]> who = new ArrayList<>(); // uid, picture, nickname
        final String title;
        final String under;
        final boolean plays;
        final boolean hasSong;
        final Bitmap cover;

        Look(JSONObject state, SongControls.Song song) {
            awake = state != null;
            there = awake && "connected".equals(state.optString("phase"));
            talking = there && state.optBoolean("talking");
            muted = there && state.optBoolean("muted");
            people = there ? state.optInt("people") : 0;
            room = there ? state.optString("room") : "";
            server = awake ? state.optString("server") : "";
            JSONArray all = there ? state.optJSONArray("who") : null;
            for (int i = 0; all != null && i < all.length(); i++) {
                JSONObject one = all.optJSONObject(i);
                if (one != null) who.add(new String[] {one.optString("uid"), one.optString("avatar"), one.optString("nick")});
            }
            hasSong = there && song != null;
            cover = hasSong ? song.cover : null;
            plays = hasSong && song.playing;
            if (hasSong) {
                title = song.name;
                under = song.artist.isEmpty() ? room : song.artist;
            } else if (there) {
                title = room;
                under = server;
            } else {
                title = "TSnow";
                under = !awake ? "点一下，回到上次的频道" : "reconnecting".equals(state.optString("phase")) ? "断线了，正在重连" : "还没进频道，点一下选服务器";
            }
        }

        String count() {
            return people + " 人在" + (!talking ? "，语音没开" : muted ? "，麦克风关着" : "");
        }
    }

    /* ---------------- drawing ---------------- */

    private static void draw(Context context, Look look) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null) return;
        for (Class<?> kind : new Class<?>[] {Wide.class, Strip.class, Small.class}) {
            for (int id : manager.getAppWidgetIds(new ComponentName(context, kind))) manager.updateAppWidget(id, view(context, kind, manager.getAppWidgetOptions(id), look));
        }
    }

    private static RemoteViews view(Context context, Class<?> kind, Bundle options, Look look) {
        boolean wide = kind == Wide.class;
        boolean small = kind == Small.class;
        RemoteViews v = new RemoteViews(context.getPackageName(), wide ? R.layout.widget_wide : small ? R.layout.widget_small : R.layout.widget_strip);
        int width = Math.max(small ? 110 : 220, options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, small ? 150 : 320));
        int height = Math.max(small || wide ? 110 : 56, options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, small || wide ? 150 : 70));
        Bitmap ermine = look.cover == null ? BitmapFactory.decodeResource(context.getResources(), R.drawable.ermine_cover) : null; // who waits when there is no song
        v.setImageViewBitmap(R.id.widget_back, WidgetArt.back(context, Math.min(width, 420), Math.min(height, 320), small && look.cover == null && look.who.isEmpty() ? ermine : look.cover, small));
        v.setTextViewText(R.id.widget_title, look.title);
        v.setTextViewText(R.id.widget_under, wide || small || !look.hasSong ? look.under : look.room + "，" + look.people + " 人在");
        v.setOnClickPendingIntent(R.id.widget_root, open(context, look.hasSong));

        if (!small) v.setImageViewBitmap(R.id.widget_cover, WidgetArt.cover(look.cover == null ? ermine : look.cover));
        v.setViewVisibility(R.id.widget_play, look.hasSong ? View.VISIBLE : View.GONE);
        v.setImageViewResource(R.id.widget_play, look.plays ? R.drawable.ball_pause : R.drawable.ball_play);
        v.setContentDescription(R.id.widget_play, look.plays ? "暂停" : "播放");
        v.setOnClickPendingIntent(R.id.widget_play, press(context, kind, "toggle"));
        if (!small) {
            v.setViewVisibility(R.id.widget_next, look.hasSong ? View.VISIBLE : View.GONE);
            v.setOnClickPendingIntent(R.id.widget_next, press(context, kind, "next"));
            v.setViewVisibility(R.id.widget_mic, look.talking ? View.VISIBLE : View.GONE);
            v.setImageViewResource(R.id.widget_mic, look.muted ? R.drawable.ball_mic_off : R.drawable.ball_mic);
            v.setContentDescription(R.id.widget_mic, look.muted ? "开麦" : "闭麦");
            v.setOnClickPendingIntent(R.id.widget_mic, press(context, kind, "mic"));
        }
        v.setViewVisibility(R.id.widget_under, wide && look.hasSong && height < 152 ? View.GONE : View.VISIBLE); // or the buttons would be cut off
        if (wide) {
            v.setViewVisibility(R.id.widget_buttons, look.hasSong ? View.VISIBLE : View.GONE);
            v.setOnClickPendingIntent(R.id.widget_prev, press(context, kind, "prev"));
            v.setViewVisibility(R.id.widget_people, look.there ? View.VISIBLE : View.GONE);
            v.setTextViewText(R.id.widget_room, look.hasSong ? look.room : "现在没在放歌");
            v.setTextViewText(R.id.widget_count, look.count());
        }
        if (wide || small) {
            v.setViewVisibility(R.id.widget_faces, look.who.isEmpty() ? View.GONE : View.VISIBLE);
            if (!look.who.isEmpty()) v.setImageViewBitmap(R.id.widget_faces, WidgetArt.faces(look.who, look.people, small ? 3 : 4));
        }
        return v;
    }

    /** A tap beside the buttons: the song page while something plays, else the app as it was left. */
    private static PendingIntent open(Context context, boolean songs) {
        Intent open = songs ? SongControls.opening(context) : new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, songs ? 7 : 8, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** To ourselves first: only there it is known whether the service still runs. */
    private static PendingIntent press(Context context, Class<?> kind, String what) {
        Intent press = new Intent(context, kind).setAction(PRESS).putExtra(SongControls.WHAT, what).setData(Uri.fromParts("song", what, null));
        return PendingIntent.getBroadcast(context, 9, press, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
