package com.opents3.client;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * window.OTS3Shell in the GUI page: what only the app can do for it. Only the
 * local GUI is ever loaded in that WebView; other links open outside. The
 * methods run on a WebView thread.
 */
final class PageBridge {
    private final Activity activity;
    private final WebView gui;
    private final MusicPanel music;
    private final PhoneSettings phone;
    private final ScreenShare share;
    private final ChatFiles files;
    private final Handler main = new Handler(Looper.getMainLooper());

    PageBridge(Activity activity, WebView gui, MusicPanel music, ScreenShare share, PhoneSettings phone) {
        this.activity = activity;
        this.gui = gui;
        this.music = music;
        this.phone = phone;
        this.share = share;
        files = new ChatFiles(activity, gui);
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

    /** Hands over the picture of this site from the last time, if there is one. */
    @JavascriptInterface
    public void musicPrepare(String url) {
        main.post(() -> music.prepare(url));
    }

    /** Opens the site without showing it. */
    @JavascriptInterface
    public void musicWarm(String url, double x, double y, double width, double height) {
        main.post(() -> music.warm(url, x, y, width, height));
    }

    /** Asks for a new picture of the site. */
    @JavascriptInterface
    public void musicPicture() {
        main.post(music::picture);
    }

    @JavascriptInterface
    public void musicReload() {
        main.post(music::reload);
    }

    /** Our way into the song site, from its own page: gui/ui/songs.js asks with the same address. */
    @JavascriptInterface
    public String musicCookies(String url) {
        String cookies = url != null && url.startsWith("https://") ? CookieManager.getInstance().getCookie(url) : null;
        return cookies == null ? "" : cookies;
    }

    /* ---- gui/ui/theme.js ---- */

    /** Width of the page's view in dp: what "device-width" means before any scaling. */
    @JavascriptInterface
    public int viewWidth() {
        return Math.round(gui.getWidth() / activity.getResources().getDisplayMetrics().density);
    }

    /* ---- gui/ui/scan.js ---- */

    /** A PNG in base64 for the album, or for another app. */
    @JavascriptInterface
    public void picture(String name, String base64, boolean share) {
        FileSaver.picture(activity, name, Base64.decode(base64, Base64.DEFAULT), share);
    }

    /* ---- gui/ui/file-view.js ---- */

    /** A file from the chat: to be opened, sent on or kept. Answers through window.__ots3File. */
    @JavascriptInterface
    public void file(String json) {
        files.call(json);
    }

    /* ---- gui/ui/phone-share.js ---- */

    @JavascriptInterface
    public void share(String json) {
        share.call(json);
    }

    /* ---- gui/ui/phone.js ---- */

    /** What Android allows us, as JSON: PhoneSettings.state(). */
    @JavascriptInterface
    public String phoneState() {
        return phone.state();
    }

    /** What src/gui/alerts.mjs told the page: shown by Android when the app is in the background. */
    @JavascriptInterface
    public void notice(String json) {
        main.post(() -> {
            try {
                Notices.get(activity).take(new JSONObject(json));
            } catch (JSONException e) {
                Log.w("OTS3", "notice from the page: " + e);
            }
        });
    }

    /** Whether silence plays in the background, so that the phone does not stop us. */
    @JavascriptInterface
    public void setSteady(boolean on) {
        Background.setSteady(on);
    }

    /** Opens Android's page, or asks, for one of these: "notices", "battery", "autostart", "app". */
    @JavascriptInterface
    public void openPhone(String what) {
        main.post(() -> phone.open(what));
    }

    /** Asks the home screen to take one of our widgets. False when it cannot be asked. */
    @JavascriptInterface
    public boolean pinWidget(String kind) {
        return Widgets.pin(activity, kind);
    }

    /** Hands the downloaded new version to Android, which asks before it installs. */
    @JavascriptInterface
    public void installUpdate(String name) {
        main.post(() -> phone.install(name));
    }
}
