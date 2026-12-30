package com.opents3.client;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.WebChromeClient;
import android.widget.FrameLayout;

/** A shared screen over the whole display, lying on its side. */
final class FullScreen {
    private final Activity activity;
    private View view;
    private WebChromeClient.CustomViewCallback callback;

    FullScreen(Activity activity) {
        this.activity = activity;
    }

    void show(View content, WebChromeClient.CustomViewCallback done) {
        if (view != null) {
            done.onCustomViewHidden();
            return;
        }
        view = content;
        callback = done;
        content.setBackgroundColor(Color.BLACK);
        content.setKeepScreenOn(true);
        // Beside the normal content, so that its padding for the system bars does not apply.
        ((FrameLayout) activity.getWindow().getDecorView()).addView(content, new FrameLayout.LayoutParams(-1, -1));
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        systemBars(false);
    }

    /** Returns false when nothing was in full screen. */
    boolean hide() {
        if (view == null) return false;
        ((FrameLayout) activity.getWindow().getDecorView()).removeView(view);
        view = null;
        WebChromeClient.CustomViewCallback done = callback;
        callback = null;
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        systemBars(true);
        done.onCustomViewHidden();
        return true;
    }

    @SuppressWarnings("deprecation")
    private void systemBars(boolean visible) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController bars = activity.getWindow().getInsetsController();
            if (bars == null) return;
            bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            if (visible) bars.show(WindowInsets.Type.systemBars());
            else bars.hide(WindowInsets.Type.systemBars());
        } else {
            activity.getWindow().getDecorView().setSystemUiVisibility(visible ? View.SYSTEM_UI_FLAG_VISIBLE
                    : View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }
}
