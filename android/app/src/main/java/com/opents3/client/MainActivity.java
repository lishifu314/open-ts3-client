package com.opents3.client;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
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
import android.view.WindowInsets;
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
    private static final int BACKGROUND = Color.rgb(0x04, 0x07, 0x0d);

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView webView;
    private MusicPanel musicPanel;
    private TextView status;
    private View statusPanel;
    private View errorActions;
    private volatile String guiUrl;
    private PermissionRequest pendingWebPermission;
    private FilePicker filePicker;
    private PhoneSettings phoneSettings;
    private String toOpen; // a conversation, from a notification, once the page is there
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
        filePicker = new FilePicker(this, REQ_FILE);
        phoneSettings = new PhoneSettings(this, REQ_PERMISSIONS);
        fullScreen = new FullScreen(this);
        screenShare = new ScreenShare(this, webView, REQ_SHARE);
        new PageBridge(this, webView, musicPanel, screenShare, phoneSettings);
        toOpen = getIntent().getStringExtra(Notices.EXTRA_UID);
        statusPanel = buildStatusPanel();
        root.addView(statusPanel, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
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
        status.setText("正在启动 TS3 语音后端…");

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

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);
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
        clipboard.setPrimaryClip(ClipData.newPlainText("TS3 语音错误信息", status.getText()));
        // Android 13+ shows its own confirmation.
        if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show();
    }

    private void quitApp() {
        stopService(new Intent(this, VoiceService.class));
        finishAndRemoveTask();
        // node::Start runs once per process: the next launch needs a fresh one.
        android.os.Process.killProcess(android.os.Process.myPid());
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
                if (gui == null || !request.getUrl().toString().startsWith(gui) || !SitePicture.PATH.equals(request.getUrl().getPath())) return null;
                return musicPanel.pictureFile();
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

    /** Only the local GUI may use the microphone, and only for audio. */
    private void handleWebPermission(PermissionRequest request) {
        Uri origin = request.getOrigin();
        // Exact origin match: a prefix test would also accept e.g. http://127.0.0.1:3 for port 38473.
        boolean ours = guiUrl != null && origin != null && guiUrl.equals(origin.toString().replaceAll("/+$", ""));
        boolean audioOnly = true;
        boolean wantsAudio = false;
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsAudio = true;
            else audioOnly = false;
        }
        if (!ours || !wantsAudio || !audioOnly) {
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else {
            pendingWebPermission = request;
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, REQ_PERMISSIONS);
        }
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
        if (requestCode != REQ_PERMISSIONS) return;
        boolean audio = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        if (pendingWebPermission != null) {
            if (audio) pendingWebPermission.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
            else pendingWebPermission.deny();
            pendingWebPermission = null;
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

    /** A tapped notification: open that conversation. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        toOpen = intent.getStringExtra(Notices.EXTRA_UID);
        openTalk();
    }

    private void openTalk() {
        if (toOpen == null || toOpen.isEmpty() || webView == null || webView.getVisibility() != View.VISIBLE) return;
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
