package com.opents3.client;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.util.Log;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

/**
 * The song-request site in its own WebView, placed over the rectangle the GUI
 * page reserves for it (gui/music-host.js). It is not an iframe: the site
 * refuses framing and keeps its login in a SameSite cookie. The site's WebView
 * gets no JavaScript interface and no permissions, so it cannot reach the
 * voice client.
 */
final class MusicPanel {
    private static final String TAG = "OTS3";

    private final Activity activity;
    private final FrameLayout root;
    private final WebView gui;
    private WebView view;
    private String loaded = "";
    private boolean failed;
    private boolean shown;

    MusicPanel(Activity activity, FrameLayout root, WebView gui) {
        this.activity = activity;
        this.root = root;
        this.gui = gui;
    }

    /* ---- called from MainActivity ---- */

    /** Back inside the site first. Returns false when there is nothing to go back to. */
    boolean goBack() {
        if (!shown || view == null || !view.canGoBack()) return false;
        view.goBack();
        return true;
    }

    void onActivityResume() {
        if (shown && view != null) view.onResume();
    }

    /** With the screen off only voice has to keep running. */
    void onActivityPause() {
        CookieManager.getInstance().flush();
        if (view != null) view.onPause();
    }

    void destroy() {
        shown = false;
        if (view == null) return;
        root.removeView(view);
        view.destroy();
        view = null;
        loaded = "";
    }

    /* ---- called from PageBridge, all on the main thread ---- */

    void show(String url, double x, double y, double width, double height) {
        if (activity.isDestroyed() || url == null || !"https".equals(Uri.parse(url).getScheme())) return;
        if (view == null) create();
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams((int) Math.round(width), (int) Math.round(height));
        p.leftMargin = (int) Math.round(x);
        p.topMargin = (int) Math.round(y);
        view.setLayoutParams(p);
        view.setVisibility(View.VISIBLE);
        if (!shown) {
            shown = true;
            view.onResume();
        }
        if (!url.equals(loaded)) load(url);
    }

    void hide() {
        shown = false;
        if (view == null) return;
        view.setVisibility(View.GONE);
        view.onPause(); // stops the site's video and animations
    }

    void reload() {
        if (view != null && !loaded.isEmpty()) load(loaded);
    }

    private void load(String url) {
        loaded = url;
        failed = false;
        status("loading", "");
        view.loadUrl(url);
    }

    private void fail(String detail) {
        failed = true;
        status("error", detail);
    }

    private void status(String phase, String detail) {
        gui.evaluateJavascript("window.__ots3Music&&window.__ots3Music("
                + JSONObject.quote(phase) + "," + JSONObject.quote(detail) + ")", null);
    }

    private static boolean sameSite(Uri a, Uri b) {
        return a.getScheme() != null && a.getScheme().equals(b.getScheme())
                && a.getAuthority() != null && a.getAuthority().equals(b.getAuthority());
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void create() {
        view = new WebView(activity);
        view.setBackgroundColor(Color.rgb(0x04, 0x07, 0x0d));
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // muted background video
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setTextZoom(100);

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame() || request.isRedirect() || sameSite(uri, Uri.parse(loaded))) return false;
                try {
                    activity.startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception e) {
                    Log.w(TAG, "no app for " + uri);
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                if (!failed) status("ready", "");
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail(String.valueOf(error.getDescription()));
            }

            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 500) {
                    fail("网站返回 " + response.getStatusCode());
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                // Without this the system would kill the whole app, voice included.
                destroy();
                fail("页面意外退出");
                return true;
            }
        });
        // Above the GUI page, below the startup/error panel.
        root.addView(view, root.indexOfChild(gui) + 1, new FrameLayout.LayoutParams(0, 0));
    }
}
