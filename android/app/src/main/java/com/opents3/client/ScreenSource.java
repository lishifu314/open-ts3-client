package com.opents3.client;

import android.content.Context;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.projection.MediaProjection;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.Surface;

import org.webrtc.CapturerObserver;
import org.webrtc.EglBase;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoFrame;

/** The phone's screen as video frames, in the size that was asked for, also after turning the phone. */
final class ScreenSource {
    /** A still screen gives no new frames; somebody who starts watching needs one. */
    private static final long REPEAT_MS = 500;

    private final MediaProjection projection;
    private final CapturerObserver out;
    private final SurfaceTextureHelper texture;
    private final DisplayManager displays;
    private final Display screen;
    private final int longSide;
    private final int shortSide;
    private final long frameNs;
    private VirtualDisplay mirror;
    private Surface surface;
    private int width;
    private int height;
    private int[] window; // the size of a single shared app, where Android tells it
    private volatile long lastNs;
    private volatile boolean stopped;

    private final DisplayManager.DisplayListener turned = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) { }
        @Override public void onDisplayRemoved(int id) { }
        @Override public void onDisplayChanged(int id) { if (id == Display.DEFAULT_DISPLAY) fit(); }
    };

    ScreenSource(Context context, EglBase.Context egl, MediaProjection projection, CapturerObserver out, int longSide, int shortSide, int fps) {
        this.projection = projection;
        this.out = out;
        this.longSide = longSide;
        this.shortSide = shortSide;
        this.frameNs = 1_000_000_000L / fps;
        displays = (DisplayManager) context.getSystemService(Context.DISPLAY_SERVICE);
        screen = displays.getDisplay(Display.DEFAULT_DISPLAY);
        texture = SurfaceTextureHelper.create("ots3-screen", egl);
        if (texture == null) throw new IllegalStateException("画面处理启动失败");
    }

    /** The projection must have its callback before this. */
    void start() {
        measure();
        texture.setTextureSize(width, height);
        surface = new Surface(texture.getSurfaceTexture());
        mirror = projection.createVirtualDisplay("ots3-screen", width, height, density(),
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, null);
        if (mirror == null) throw new IllegalStateException("系统没有给出屏幕画面");
        out.onCapturerStarted(true);
        texture.startListening(this::onFrame);
        displays.registerDisplayListener(turned, new Handler(Looper.getMainLooper()));
        texture.getHandler().postDelayed(this::repeat, REPEAT_MS);
    }

    @SuppressWarnings("deprecation")
    private DisplayMetrics metrics() {
        DisplayMetrics m = new DisplayMetrics();
        screen.getRealMetrics(m);
        return m;
    }

    private int density() {
        return Math.max(1, metrics().densityDpi);
    }

    /** Into the wanted size without changing the shape. Encoders want multiples of 16. */
    private boolean measure() {
        DisplayMetrics m = metrics();
        int w = window != null ? window[0] : m.widthPixels;
        int h = window != null ? window[1] : m.heightPixels;
        double scale = Math.min(1.0, Math.min((double) longSide / Math.max(w, h), (double) shortSide / Math.min(w, h)));
        int nw = Math.max(16, (int) Math.round(w * scale / 16) * 16);
        int nh = Math.max(16, (int) Math.round(h * scale / 16) * 16);
        boolean other = nw != width || nh != height;
        width = nw;
        height = nh;
        return other;
    }

    private void fit() {
        if (stopped || mirror == null || !measure()) return;
        texture.setTextureSize(width, height);
        // Resized, not made again: since Android 14 one permission is good for one display.
        mirror.resize(width, height, density());
    }

    void onWindowSize(int w, int h) {
        if (w <= 0 || h <= 0) return;
        window = new int[] {w, h};
        fit();
    }

    private void onFrame(VideoFrame frame) {
        long now = System.nanoTime();
        if (stopped || now - lastNs < frameNs * 8 / 10) return; // the screen may run at 120 Hz
        lastNs = now;
        // Its own time stamp: a repeated frame still has the old one and would be dropped.
        out.onFrameCaptured(new VideoFrame(frame.getBuffer(), frame.getRotation(), now));
    }

    private void repeat() {
        if (stopped) return;
        if (System.nanoTime() - lastNs > REPEAT_MS * 1_000_000L) texture.forceFrame();
        texture.getHandler().postDelayed(this::repeat, REPEAT_MS);
    }

    void stop() {
        if (stopped) return;
        stopped = true;
        displays.unregisterDisplayListener(turned);
        texture.stopListening();
        if (mirror != null) mirror.release();
        if (surface != null) surface.release();
        out.onCapturerStopped();
        texture.dispose();
    }
}
