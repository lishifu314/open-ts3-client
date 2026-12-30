package com.opents3.client;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Many phones stop what runs in the background, foreground service or not, and
 * say nothing: then no message arrives until the app is opened again. Two things
 * against that. A clock that ticks every two seconds notices afterwards that it
 * was stopped, and for how long, so that the page can say so. And a sound without
 * any sound: what plays something is left alone by most of them.
 */
final class Background {
    private static final String TAG = "OTS3";
    private static final long TICK = 2_000;
    private static final long GAP = 9_000; // later than that is no accident
    private static final int RATE = 48_000;

    // Guarded by the class.
    private static long since; // when the app went to the background; 0: it is in front
    private static long last; // the last tick
    private static long stopped;
    private static long longest;
    private static JSONObject before; // how it was the last time
    private static boolean steady = true;
    private static AudioTrack silence;
    private static Thread clock;

    private Background() { }

    static synchronized void begin() {
        if (since != 0) return;
        since = last = SystemClock.elapsedRealtime();
        stopped = longest = 0;
        if (steady) play();
        clock = new Thread(Background::tick, "ots3-clock");
        clock.setDaemon(true);
        clock.start();
    }

    static synchronized void end() {
        if (since == 0) return;
        look();
        try {
            before = new JSONObject().put("seconds", (last - since) / 1000).put("stopped", stopped / 1000).put("longest", longest / 1000);
        } catch (JSONException e) {
            before = null;
        }
        since = 0;
        quiet();
        if (clock != null) clock.interrupt();
        clock = null;
    }

    /** How the last time in the background went: { seconds, stopped, longest }, or null. */
    static synchronized JSONObject before() {
        return before;
    }

    static synchronized void setSteady(boolean on) {
        steady = on;
        if (since == 0) return;
        if (on) play();
        else quiet();
    }

    private static void tick() {
        while (true) {
            try {
                Thread.sleep(TICK);
            } catch (InterruptedException e) {
                return;
            }
            synchronized (Background.class) {
                if (Thread.currentThread() != clock) return;
                look();
            }
        }
    }

    private static void look() {
        long now = SystemClock.elapsedRealtime(); // goes on while the phone sleeps
        long gap = now - last;
        last = now;
        if (gap < GAP) return;
        stopped += gap - TICK;
        longest = Math.max(longest, gap - TICK);
        Log.w(TAG, "stopped in the background for " + gap / 1000 + " s");
    }

    /** One second of nothing, again and again: the audio hardware does it alone. */
    private static void play() {
        if (silence != null) return;
        try {
            int bytes = RATE * 2;
            AudioTrack track = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                    .setAudioFormat(new AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(bytes)
                    .build();
            track.write(new short[bytes / 2], 0, bytes / 2);
            track.setLoopPoints(0, bytes / 2, -1);
            track.play();
            silence = track;
        } catch (Exception e) {
            Log.w(TAG, "no silence: " + e);
        }
    }

    private static void quiet() {
        if (silence == null) return;
        try {
            silence.stop();
        } catch (IllegalStateException e) {
            // it never played
        }
        silence.release();
        silence = null;
    }
}
