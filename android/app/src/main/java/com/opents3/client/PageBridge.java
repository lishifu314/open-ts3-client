package com.opents3.client;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

/**
 * window.OTS3Shell in the GUI page: what only the app can do for it. Only the
 * local GUI is ever loaded in that WebView; other links open outside. The
 * methods run on a WebView thread.
 */
final class PageBridge {
    private final Activity activity;
    private final WebView gui;
    private final MusicPanel music;
    private final Notices notices;
    private final ScreenShare share;
    private final Handler main = new Handler(Looper.getMainLooper());

    PageBridge(Activity activity, WebView gui, MusicPanel music, Notices notices, ScreenShare share) {
        this.activity = activity;
        this.gui = gui;
        this.music = music;
        this.notices = notices;
        this.share = share;
        gui.addJavascriptInterface(this, "OTS3Shell");
    }

    /* ---- gui/music-host.js ---- */

    @JavascriptInterface
    public void musicShow(String url, double x, double y, double width, double height) {
        main.post(() -> music.show(url, x, y, width, height));
    }

    @JavascriptInterface
    public void musicHide() {
        main.post(music::hide);
    }

    @JavascriptInterface
    public void musicReload() {
        main.post(music::reload);
    }

    /* ---- gui/ui/theme.js ---- */

    /** Width of the page's view in dp: what "device-width" means before any scaling. */
    @JavascriptInterface
    public int viewWidth() {
        return Math.round(gui.getWidth() / activity.getResources().getDisplayMetrics().density);
    }

    /* ---- gui/ui/phone-share.js ---- */

    @JavascriptInterface
    public void share(String json) {
        share.call(json);
    }

    /* ---- gui/ui/alerts.js ---- */

    @JavascriptInterface
    public void showNotice(String title, String text, String uid) {
        main.post(() -> notices.show(title, text, uid));
    }
}
