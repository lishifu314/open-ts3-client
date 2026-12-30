package com.opents3.client;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.PixelCopy;
import android.view.View;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * How the song-request site looked last, for the GUI page: it moves this while
 * the pages move (gui/music-host.js). The newest one is kept on the phone, so
 * that there is one from the start. On the main thread, but for file().
 */
final class SitePicture {
    static final String PATH = "/music-picture.jpg";
    private static final String TAG = "OTS3";
    private static final int MAX_WIDTH = 1080;

    /** Called on the main thread with the number of a new picture and the width of the view it shows. */
    interface Listener {
        void onPicture(int number, int width);
    }

    private final Activity activity;
    private final Listener listener;
    private final File folder;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile byte[] jpeg;
    private Bitmap paper; // used again and again
    private int number;
    private int width;
    private String site = "";
    private boolean busy;
    private boolean kept = true; // on the phone

    SitePicture(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
        folder = new File(activity.getCacheDir(), "song-site");
    }

    /** Another site, or the start: the picture of the last time. */
    void open(String url) {
        if (url.equals(site)) return;
        site = url;
        String name = name(url);
        worker.execute(() -> {
            File[] files = folder.listFiles((dir, file) -> file.startsWith(name + "-"));
            if (files == null || files.length == 0) return;
            try {
                byte[] data = Files.readAllBytes(files[0].toPath());
                int wide = Integer.parseInt(files[0].getName().replaceAll("^.*-|\\.jpg$", ""));
                main.post(() -> {
                    if (url.equals(site) && number == 0) have(data, wide, true);
                });
            } catch (IOException | NumberFormatException e) {
                Log.w(TAG, "old picture: " + e);
            }
        });
    }

    /** What is on the screen where this view is. `still` is asked again afterwards: has it been there all the time? */
    void take(View view, java.util.function.BooleanSupplier still) {
        int w = view.getWidth();
        int h = view.getHeight();
        if (busy || w <= 0 || h <= 0 || !still.getAsBoolean()) return;
        float scale = Math.min(1f, (float) MAX_WIDTH / w);
        int pw = Math.round(w * scale);
        int ph = Math.max(1, Math.round(h * scale));
        if (paper == null || paper.getWidth() != pw || paper.getHeight() != ph) paper = Bitmap.createBitmap(pw, ph, Bitmap.Config.ARGB_8888);
        int[] at = new int[2];
        view.getLocationInWindow(at);
        String from = site;
        Bitmap bitmap = paper;
        busy = true;
        try {
            PixelCopy.request(activity.getWindow(), new Rect(at[0], at[1], at[0] + w, at[1] + h), bitmap, result -> {
                if (result != PixelCopy.SUCCESS || !still.getAsBoolean()) {
                    busy = false;
                    return;
                }
                worker.execute(() -> {
                    ByteArrayOutputStream out = new ByteArrayOutputStream(300_000);
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out);
                    main.post(() -> {
                        busy = false;
                        if (from.equals(site)) have(out.toByteArray(), w, false);
                    });
                });
            }, main);
        } catch (IllegalArgumentException e) { // the window has nothing to show yet
            busy = false;
            Log.w(TAG, "no picture: " + e);
        }
    }

    private void have(byte[] data, int wide, boolean old) {
        jpeg = data;
        width = wide;
        kept = old;
        number += 1;
        listener.onPicture(number, wide);
    }

    /** Puts the newest one on the phone. Not after every picture: once the site is left. */
    void keep() {
        if (kept || jpeg == null) return;
        kept = true;
        byte[] data = jpeg;
        String name = name(site) + "-" + width + ".jpg";
        worker.execute(() -> {
            try {
                Files.createDirectories(folder.toPath());
                File part = new File(folder, "part");
                Files.write(part.toPath(), data);
                File[] files = folder.listFiles();
                if (files != null) for (File file : files) if (!file.equals(part) && !file.delete()) Log.w(TAG, "old picture stays: " + file);
                if (!part.renameTo(new File(folder, name))) Log.w(TAG, "picture not kept");
            } catch (IOException e) {
                Log.w(TAG, "picture not kept: " + e);
            }
        });
    }

    /** The answer to PATH. On any thread. */
    WebResourceResponse file() {
        byte[] data = jpeg;
        if (data == null) return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
        return new WebResourceResponse("image/jpeg", null, 200, "OK", Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(data));
    }

    void close() {
        worker.shutdown();
    }

    private static String name(String url) {
        return Integer.toHexString(url.hashCode());
    }
}
