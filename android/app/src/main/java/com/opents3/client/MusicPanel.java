package com.opents3.client;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.inputmethod.InputMethodManager;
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

import java.util.Locale;

/**
 * The song-request site in its own WebView, placed over the rectangle the GUI
 * page reserves for it (gui/music-host.js). It is not an iframe: the site
 * refuses framing and keeps its login in a SameSite cookie. The site's WebView
 * gets no JavaScript interface and no permissions, so it cannot reach the
 * voice client.
 *
 * While the pages of the GUI move, that page shows a picture of the site
 * (SitePicture.java) and this view cannot be seen. It keeps its size and its
 * place all the time, and is only made transparent: to lay it out and to draw it
 * anew is what makes a phone stumble.
 */
final class MusicPanel {
    private static final String TAG = "OTS3";

    private final Activity activity;
    private final FrameLayout root;
    private final WebView gui;
    private static final float ALMOST_NOTHING = 0.01f; // drawn, but nobody sees it
    private static final long DRAWN_MS = 500; // by then at the latest
    private static final long LOOKS_DONE_MS = 1_200;

    private final SitePicture picture;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable takePicture = this::picture;
    private WebView view;
    private String loaded = "";
    private boolean failed;
    private boolean ready; // the site has something to show
    private boolean live; // it is what the person looks at, and it gets the fingers
    private int turn; // counts how often that changed: what comes late is dropped

    MusicPanel(Activity activity, FrameLayout root, WebView gui) {
        this.activity = activity;
        this.root = root;
        this.gui = gui;
        picture = new SitePicture(activity, (number, width) -> gui.evaluateJavascript(
                "window.__ots3MusicPicture&&window.__ots3MusicPicture(" + number + "," + width + ")", null));
    }

    /* ---- called from MainActivity ---- */

    /** Back inside the site first. Returns false when there is nothing to go back to. */
    boolean goBack() {
        if (!live || view == null || !view.canGoBack()) return false;
        view.goBack();
        return true;
    }

    void onActivityResume() {
        if (live && view != null) view.onResume();
    }

    /** With the screen off only voice has to keep running. */
    void onActivityPause() {
        CookieManager.getInstance().flush();
        if (view != null) view.onPause();
        picture.keep();
    }

    /** The activity ends. */
    void destroy() {
        remove();
        picture.close();
    }

    private void remove() {
        live = false;
        ready = false;
        turn += 1;
        main.removeCallbacks(takePicture);
        if (view == null) return;
        root.removeView(view);
        view.destroy();
        view = null;
        loaded = "";
    }

    /* ---- called from PageBridge, all on the main thread ---- */

    void show(String url, double x, double y, double width, double height) {
        if (!place(url, x, y, width, height)) return;
        if (!live) {
            live = true;
            turn += 1;
            view.onResume();
            view.setAlpha(ALMOST_NOTHING);
        }
        if (!url.equals(loaded)) load(url);
        else reveal();
    }

    void hide() {
        if (view == null || !live) return;
        live = false;
        turn += 1;
        main.removeCallbacks(takePicture);
        view.setAlpha(0f);
        if (view.hasFocus()) {
            InputMethodManager keyboard = activity.getSystemService(InputMethodManager.class);
            if (keyboard != null) keyboard.hideSoftInputFromWindow(view.getWindowToken(), 0);
            gui.requestFocus();
        }
        view.onPause(); // stops the site's video and animations
        picture.keep();
    }

    void prepare(String url) {
        if (url != null && !activity.isDestroyed()) picture.open(url);
    }

    /** Opens the site before anybody looks at it. */
    void warm(String url, double x, double y, double width, double height) {
        if (live || (url != null && url.equals(loaded)) || !place(url, x, y, width, height)) return;
        view.setAlpha(0f);
        load(url);
    }

    void picture() {
        if (view == null) return;
        int mine = turn;
        picture.take(view, () -> mine == turn && live && ready && !failed && view != null && view.getAlpha() == 1f);
    }

    WebResourceResponse pictureFile() {
        return picture.file();
    }

    /** The site itself on top of its picture, as soon as it has drawn. */
    private void reveal() {
        if (!live || !ready || view.getAlpha() == 1f) return;
        int mine = turn;
        Runnable now = () -> {
            if (mine != turn || view == null || view.getAlpha() == 1f) return;
            view.setAlpha(1f);
            pictureIn(LOOKS_DONE_MS);
        };
        view.postVisualStateCallback(mine, new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long id) {
                now.run();
            }
        });
        main.postDelayed(now, DRAWN_MS);
    }

    private void pictureIn(long ms) {
        main.removeCallbacks(takePicture);
        main.postDelayed(takePicture, ms);
    }

    /** False when there is nothing to place. */
    private boolean place(String url, double x, double y, double width, double height) {
        if (activity.isDestroyed() || url == null || !"https".equals(Uri.parse(url).getScheme())) return false;
        if (view == null) create();
        picture.open(url);
        FrameLayout.LayoutParams p = (FrameLayout.LayoutParams) view.getLayoutParams();
        int w = (int) Math.round(width);
        int h = (int) Math.round(height);
        int top = (int) Math.round(y);
        if (p.width != w || p.height != h || p.topMargin != top) {
            FrameLayout.LayoutParams next = new FrameLayout.LayoutParams(w, h);
            next.topMargin = top;
            view.setLayoutParams(next);
        }
        view.setTranslationX((float) x); // follows the page while a finger moves it and there is no picture yet
        return true;
    }

    void reload() {
        if (view != null && !loaded.isEmpty()) load(loaded);
    }

    private void load(String url) {
        loaded = url;
        failed = false;
        ready = false;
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

    /** Whether the site moves something sideways at this place itself. Asked when a finger comes down. */
    private static final String NEEDS_IT = "(function(e){for(;e&&e.nodeType===1;e=e.parentElement){"
            + "if(e.matches('input,textarea,canvas,[draggable=true],[role=slider]'))return true;var s=getComputedStyle(e);"
            + "if(/auto|scroll/.test(s.overflowX)&&e.scrollWidth>e.clientWidth+2||/^(none|pan-y|pinch-zoom)$/.test(s.touchAction))return true}"
            + "return false})(document.elementFromPoint(%.1f,%.1f))";

    /** A finger that goes sideways turns the pages of the GUI: from then on that page gets it. */
    @SuppressLint("ViewConstructor")
    private final class SiteView extends WebView {
        private final int slop = ViewConfiguration.get(activity).getScaledTouchSlop();
        private float downX; // on the screen: this view moves along
        private float downY;
        private boolean theirs; // the site keeps this finger
        private boolean handed;
        private int fingers; // counts them, so that a late answer is not taken for the next one

        SiteView() {
            super(activity);
        }

        @SuppressLint("ClickableViewAccessibility")
        @Override
        public boolean onTouchEvent(MotionEvent e) {
            int action = e.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                if (!live) return false; // for the page below
                picture(); // it may be about to leave
                downX = e.getRawX();
                downY = e.getRawY();
                theirs = true; // until the site has answered
                handed = false;
                int mine = ++fingers;
                float density = getResources().getDisplayMetrics().density;
                evaluateJavascript(String.format(Locale.ROOT, NEEDS_IT, e.getX() / density, e.getY() / density), answer -> {
                    if (mine == fingers) theirs = !"false".equals(answer);
                });
            } else if (action == MotionEvent.ACTION_POINTER_DOWN && !handed) {
                fingers += 1;
                theirs = true;
            } else if (action == MotionEvent.ACTION_MOVE && !handed && !theirs) {
                float dx = Math.abs(e.getRawX() - downX);
                float dy = Math.abs(e.getRawY() - downY);
                if (dy > slop && dy >= dx) {
                    theirs = true; // it scrolls
                } else if (dx > slop && dx > dy * 1.5f) {
                    handed = true;
                    MotionEvent cancel = MotionEvent.obtain(e);
                    cancel.setAction(MotionEvent.ACTION_CANCEL);
                    super.onTouchEvent(cancel);
                    cancel.recycle();
                    pass(e, MotionEvent.ACTION_DOWN, downX, downY);
                }
            }
            if (!handed) return super.onTouchEvent(e);
            if (action != MotionEvent.ACTION_POINTER_DOWN && action != MotionEvent.ACTION_POINTER_UP) pass(e, action, e.getRawX(), e.getRawY());
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) handed = false;
            return true;
        }

        private void pass(MotionEvent e, int action, float rawX, float rawY) {
            int[] at = new int[2];
            gui.getLocationOnScreen(at);
            MotionEvent copy = MotionEvent.obtain(e.getDownTime(), e.getEventTime(), action, rawX - at[0], rawY - at[1], e.getMetaState());
            copy.setSource(e.getSource());
            gui.dispatchTouchEvent(copy);
            copy.recycle();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void create() {
        view = new SiteView();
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
            public void onPageCommitVisible(WebView v, String url) {
                ready = true;
                reveal();
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                ready = true;
                reveal();
                if (!failed) status("ready", "");
                int mine = turn;
                main.postDelayed(() -> {
                    if (mine == turn && !live && view != null) view.onPause(); // opened in advance: it may rest now
                }, LOOKS_DONE_MS * 2);
                if (live) pictureIn(LOOKS_DONE_MS);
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
                remove();
                fail("页面意外退出");
                return true;
            }
        });
        // Above the GUI page, below the startup/error panel.
        root.addView(view, root.indexOfChild(gui) + 1, new FrameLayout.LayoutParams(0, 0));
    }
}
