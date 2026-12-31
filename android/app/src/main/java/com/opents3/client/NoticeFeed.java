package com.opents3.client;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Listens to the backend for what a person wants to know, and for where we are
 * (GET /api/alerts, one JSON object a line). It belongs to the service: the page may be asleep or
 * gone while the app is in the background, this is not.
 */
final class NoticeFeed extends Thread {
    interface Listener { void onNotice(JSONObject notice); }

    private static final String TAG = "OTS3";
    private static final int SILENCE_MS = 40_000; // the backend says something every 15 seconds
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Listener listener;
    private volatile boolean over;

    NoticeFeed(Listener listener) {
        super("ots3-notices");
        this.listener = listener;
        setDaemon(true);
    }

    void end() {
        over = true;
        interrupt();
    }

    @Override
    public void run() {
        while (!over) {
            String url = NodeRuntime.url();
            if (url != null) {
                try {
                    listen(url);
                } catch (Exception e) {
                    if (!over) Log.w(TAG, "notices: " + e);
                }
            }
            try {
                Thread.sleep(1000);
            } catch (InterruptedException e) {
                // over, or simply once more
            }
        }
    }

    private void listen(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url + "/api/alerts").openConnection();
        c.setConnectTimeout(3000);
        c.setReadTimeout(SILENCE_MS);
        try (BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            for (String line = in.readLine(); line != null && !over; line = in.readLine()) {
                if (line.isEmpty()) continue;
                JSONObject notice = new JSONObject(line);
                main.post(() -> { if (!over) listener.onNotice(notice); });
            }
        } finally {
            c.disconnect();
        }
    }

    /** A message from the answer field of a banner. Not on the main thread. */
    static boolean send(String uid, String text) {
        boolean room = "#".equals(uid);
        try {
            JSONObject body = new JSONObject().put("text", text);
            if (!room) body.put("uid", uid);
            return post(room ? "/api/message" : "/api/action/private-message", body);
        } catch (JSONException e) {
            return false;
        }
    }

    /** The microphone, from the button of the standing notification. Not on the main thread. */
    static void mute(boolean on) {
        try {
            post("/api/mute", new JSONObject().put("input", on));
        } catch (JSONException e) {
            // cannot happen
        }
    }

    /** What a button for the song does; everybody hears it. Null when it went well, else why not. Not on the main thread. */
    static String song(String what, Object value) {
        try {
            return ask("/api/action/song-order", new JSONObject().put("what", what).putOpt("value", value));
        } catch (JSONException e) {
            return String.valueOf(e);
        }
    }

    private static boolean post(String path, JSONObject body) {
        return ask(path, body) == null;
    }

    private static String ask(String path, JSONObject body) {
        String url = NodeRuntime.url();
        if (url == null) return "TSnow 没有在运行";
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url + path).openConnection();
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setConnectTimeout(3000);
            c.setReadTimeout(15_000);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = c.getOutputStream()) {
                out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (c.getResponseCode() == 200) return null;
            try (BufferedReader in = new BufferedReader(new InputStreamReader(c.getErrorStream(), StandardCharsets.UTF_8))) {
                return new JSONObject(in.readLine()).optString("error", "没有成功");
            }
        } catch (Exception e) {
            Log.w(TAG, path + ": " + e);
            return "没有成功，再试一次";
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
