package com.opents3.client;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** Full-screen WebView showing the same GUI as the desktop app, served by the local Node backend. */
public class MainActivity extends Activity implements NodeRuntime.Listener {
    private static final String TAG = "OTS3";
    private static final int REQ_PERMISSIONS = 1;
    private static final int REQ_FILE = 2;
    private static final int REQ_SHARE = 3;
    private static final int REQ_CAMERA = 4;
    private static final int BACKGROUND = Color.rgb(0x04, 0x07, 0x0d);

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView webView;
    private MusicPanel musicPanel;
    private TextView status;
    private View statusPanel;
    private View greeting; // the ermine, while it starts
    private View errorActions;
    private volatile String guiUrl;
    private PermissionRequest pendingWebPermission;
    private FilePicker filePicker;
    private PhoneSettings phoneSettings;
    private String toOpen; // a conversation, from a notification, once the page is there
    private String toFollow; // a ts3server link that was tapped somewhere
    private ShareIn shareIn;
    private FullScreen fullScreen;
    private ScreenShare screenShare;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BACKGROUND);
        webView = new WebView(this);
        webView.setBackgroundColor(BACKGROUND);
        webView.setVisibility(View.INVISIBLE);
        configureWebView(webView);
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        musicPanel = new MusicPanel(this, root, webView);
        shareIn = new ShareIn(this);
        filePicker = new FilePicker(this, REQ_FILE, REQ_CAMERA);
        phoneSettings = new PhoneSettings(this, REQ_PERMISSIONS);
        fullScreen = new FullScreen(this);
        screenShare = new ScreenShare(this, webView, REQ_SHARE);
        new PageBridge(this, webView, musicPanel, screenShare, phoneSettings);
        if (savedInstanceState == null) understand(getIntent());
        statusPanel = buildStatusPanel();
        root.addView(statusPanel, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        darkBars();
        applySystemBarInsets(root);

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }

        requestRuntimePermissions();
        NodeRuntime.start(this, this);
    }

    /** Startup text; on an error it shows the full reason with copy/quit buttons. */
    private View buildStatusPanel() {
        status = new TextView(this);
        status.setTextColor(Color.rgb(0xe6, 0xed, 0xf3));
        status.setTextSize(16);
        status.setGravity(Gravity.CENTER);
        status.setPadding(48, 48, 48, 24);
        status.setText("正在启动 TSnow…");

        Button copy = new Button(this);
        copy.setText("复制错误信息");
        copy.setOnClickListener(v -> copyStatus());
        Button quit = new Button(this);
        quit.setText("退出应用");
        quit.setOnClickListener(v -> quitApp());
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.CENTER);
        actions.setPadding(24, 0, 24, 48);
        actions.addView(copy);
        actions.addView(quit);
        actions.setVisibility(View.GONE);
        errorActions = actions;

        ImageView ermine = new ImageView(this);
        ermine.setImageResource(R.drawable.ermine);
        ermine.setAdjustViewBounds(true);
        greeting = ermine;

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams place = new LinearLayout.LayoutParams(Math.round(210 * getResources().getDisplayMetrics().density), -2);
        place.gravity = Gravity.CENTER_HORIZONTAL;
        column.addView(ermine, place);
        column.addView(status, new LinearLayout.LayoutParams(-1, -2));
        column.addView(actions, new LinearLayout.LayoutParams(-1, -2));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(column, new ScrollView.LayoutParams(-1, -2));
        return scroll;
    }

    private void copyStatus() {
        ClipboardManager clipboard = getSystemService(ClipboardManager.class);
        if (clipboard == null) return;
        clipboard.setPrimaryClip(ClipData.newPlainText("TSnow 错误信息", status.getText()));
        // Android 13+ shows its own confirmation.
        if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show();
    }

    private void quitApp() {
        stopService(new Intent(this, VoiceService.class));
        Widgets.asleep(this);
        finishAndRemoveTask();
        // node::Start runs once per process: the next launch needs a fresh one.
        android.os.Process.killProcess(android.os.Process.myPid());
    }

    /** No pale strip behind Android's own buttons: what is under them is ours, and dark. */
    @SuppressWarnings("deprecation") // the colours count until Android 14
    private void darkBars() {
        Window window = getWindow();
        window.setStatusBarColor(BACKGROUND);
        window.setNavigationBarColor(BACKGROUND);
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 30 && window.getInsetsController() != null) {
            window.getInsetsController().setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        }
    }

    /** targetSdk 35+ draws edge to edge: keep the page clear of the status/navigation bars and keyboard. */
    private void applySystemBarInsets(View root) {
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        root.requestApplyInsets();
    }

    private void configureWebView(WebView view) {
        // Debug builds: inspect the page from desktop Chrome at chrome://inspect.
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // voice must play without a tap
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // Fingers never zoom the page. Its viewport tag sets the size: gui/ui/theme.js.
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true);
        s.setTextZoom(100);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER); // or a pull stretches the whole page

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (guiUrl != null && uri.toString().startsWith(guiUrl)) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception e) {
                    Log.w(TAG, "no app for " + uri);
                }
                return true;
            }

            /** On a thread of the WebView. */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                String gui = guiUrl;
                String path = request.getUrl().getPath();
                if (gui == null || path == null || !request.getUrl().toString().startsWith(gui + "/")) return null;
                if (path.startsWith(ShareIn.PATH)) return shareIn.read(path);
                return SitePicture.PATH.equals(path) ? musicPanel.pictureFile() : null;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                v.setVisibility(View.VISIBLE);
                statusPanel.setVisibility(View.GONE);
                openTalk();
            }
        });

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                main.post(() -> handleWebPermission(request));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (request == pendingWebPermission) pendingWebPermission = null;
            }

            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return filePicker.open(callback, params);
            }

            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); // no grey play sign before the first picture
            }

            @Override
            public void onShowCustomView(View content, CustomViewCallback callback) {
                fullScreen.show(content, callback);
            }

            @Override
            public void onHideCustomView() {
                fullScreen.hide();
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d("OTS3-WEB", m.messageLevel() + " " + m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });

        // Channel files: <a download> links to the local backend.
        view.setDownloadListener((url, userAgent, disposition, mimeType, size) -> {
            if (guiUrl != null && url.startsWith(guiUrl + "/api/file?")) FileSaver.save(this, url);
        });
    }

    /** Only the local GUI may use the microphone, and the camera for codes. */
    private void handleWebPermission(PermissionRequest request) {
        Uri origin = request.getOrigin();
        // Exact origin match: a prefix test would also accept e.g. http://127.0.0.1:3 for port 38473.
        boolean ours = guiUrl != null && origin != null && guiUrl.equals(origin.toString().replaceAll("/+$", ""));
        List<String> missing = ours ? missing(request) : null;
        if (missing == null) {
            request.deny();
        } else if (missing.isEmpty()) {
            request.grant(request.getResources());
        } else {
            if (pendingWebPermission != null) pendingWebPermission.deny();
            pendingWebPermission = request;
            requestPermissions(missing.toArray(new String[0]), REQ_PERMISSIONS);
        }
    }

    /** What the person has yet to allow for this, or null when the page asks for something that it never needs. */
    private List<String> missing(PermissionRequest request) {
        List<String> missing = new ArrayList<>();
        for (String r : request.getResources()) {
            String permission = PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) ? Manifest.permission.RECORD_AUDIO
                    : PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) ? Manifest.permission.CAMERA : null;
            if (permission == null) return null;
            if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) missing.add(permission);
        }
        return missing;
    }

    private void requestRuntimePermissions() {
        List<String> wanted = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            wanted.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            wanted.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (wanted.isEmpty()) {
            VoiceService.start(this);
        } else {
            requestPermissions(wanted.toArray(new String[0]), REQ_PERMISSIONS);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQ_CAMERA) filePicker.onPermission();
        if (requestCode != REQ_PERMISSIONS) return;
        PermissionRequest waiting = pendingWebPermission;
        pendingWebPermission = null;
        if (waiting != null) {
            List<String> missing = missing(waiting);
            if (missing != null && missing.isEmpty()) waiting.grant(waiting.getResources());
            else waiting.deny();
        }
        // Without microphone permission the app still connects and plays voice.
        VoiceService.start(this);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE) filePicker.onResult(resultCode, data);
        if (requestCode == REQ_SHARE) screenShare.onResult(resultCode, data);
    }

    @Override
    public void onReady(String url) {
        main.post(() -> {
            guiUrl = url;
            status.setText("正在打开界面…");
            webView.loadUrl(url);
        });
    }

    @Override
    public void onError(String message) {
        main.post(() -> {
            statusPanel.setVisibility(View.VISIBLE);
            greeting.setVisibility(View.GONE);
            status.setGravity(Gravity.START);
            status.setTextSize(13);
            status.setTypeface(Typeface.MONOSPACE);
            status.setTextIsSelectable(true);
            status.setText(message);
            errorActions.setVisibility(View.VISIBLE);
            webView.setVisibility(View.INVISIBLE);
        });
    }

    /**
     * Back inside the song-request site, then one screen back in the GUI, and only
     * from its first screen to the background: closing would end the call.
     */
    private void goBack() {
        if (fullScreen != null && fullScreen.hide()) return;
        if (musicPanel != null && musicPanel.goBack()) return;
        if (webView == null || webView.getVisibility() != View.VISIBLE) {
            moveTaskToBack(true);
            return;
        }
        webView.evaluateJavascript("Boolean(window.__ots3Back&&window.__ots3Back())", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        goBack();
    }

    /** From a notification: its conversation. Or a ts3server link: gui/ui/scan.js. */
    private void understand(Intent intent) {
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return; // back to the app, and that link is long done
        if (shareIn.understand(intent)) return;
        toOpen = intent.getStringExtra(Notices.EXTRA_UID);
        Uri link = intent.getData();
        if (link != null && "ts3server".equalsIgnoreCase(link.getScheme())) toFollow = link.toString();
    }

    /** A tapped notification or link. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        understand(intent);
        openTalk();
    }

    private void openTalk() {
        if (webView == null || webView.getVisibility() != View.VISIBLE) return;
        if (toFollow != null) webView.evaluateJavascript("window.__ots3Link&&window.__ots3Link(" + JSONObject.quote(toFollow) + ")", null);
        toFollow = null;
        String shared = shareIn.take();
        if (shared != null) webView.evaluateJavascript("window.__ots3Shared&&window.__ots3Shared(" + shared + ")", null);
        if (toOpen == null || toOpen.isEmpty()) return;
        webView.evaluateJavascript("window.__ots3Open&&window.__ots3Open(" + JSONObject.quote(toOpen) + ")", null);
        toOpen = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        VoiceService.setInFront(true);
        if (webView != null) webView.evaluateJavascript("window.__ots3Phone&&window.__ots3Phone()", null); // perhaps back from Android's settings
        musicPanel.onActivityResume();
    }

    // The GUI WebView is deliberately not paused here: voice keeps flowing with
    // the screen off (the foreground service keeps the process alive).
    @Override
    protected void onPause() {
        VoiceService.setInFront(false);
        musicPanel.onActivityPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        NodeRuntime.removeListener(this);
        if (musicPanel != null) musicPanel.destroy();
        if (screenShare != null) screenShare.release();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
