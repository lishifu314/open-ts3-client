package com.opents3.client;

import android.content.Context;
import android.content.res.AssetManager;
import android.os.Process;
import android.system.Os;
import android.system.OsConstants;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;

/**
 * Runs the Node backend (assets/nodejs-project, nodejs-mobile libnode.so) once per
 * process and reports the local GUI URL when its HTTP server answers.
 */
final class NodeRuntime {
    private static final String TAG = "OTS3";
    private static final String PROJECT = "nodejs-project";
    private static final String VERSION_FILE = "assets-version.txt";
    private static final String ERROR_FILE = "node-error.txt"; // written by main.mjs on a startup error
    private static final String LOG_FILE = "node-log.txt";     // Node's stdout/stderr, from native-lib.cpp
    private static final long START_TIMEOUT_MS = 45_000;
    private static final int LOG_TAIL_LINES = 40;

    interface Listener {
        void onReady(String url);
        void onError(String message);
    }

    private static final List<Listener> listeners = new ArrayList<>();
    private static boolean started;
    private static String readyUrl;
    private static String failure;

    private static native int startNode(String[] args, String home);

    private NodeRuntime() {}

    static synchronized String url() {
        return readyUrl;
    }

    static synchronized void start(Context context, Listener listener) {
        if (readyUrl != null) { if (listener != null) listener.onReady(readyUrl); return; }
        if (failure != null) { if (listener != null) listener.onError(failure); return; }
        if (listener != null) listeners.add(listener);
        if (started) return;
        started = true;
        final Context app = context.getApplicationContext();
        new Thread(() -> boot(app), "nodejs-init").start();
    }

    static synchronized void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    private static void boot(Context app) {
        try {
            File home = app.getFilesDir();
            File project = new File(home, PROJECT);
            copyAssetsIfChanged(app.getAssets(), project);
            File urlFile = new File(home, "gui-url.txt");
            File errorFile = new File(home, ERROR_FILE);
            //noinspection ResultOfMethodCallIgnored
            urlFile.delete();
            //noinspection ResultOfMethodCallIgnored
            errorFile.delete();

            try {
                System.loadLibrary("ots3native");
            } catch (UnsatisfiedLinkError e) {
                long pageSize = Os.sysconf(OsConstants._SC_PAGESIZE);
                fail("无法加载 Node 运行时（libnode.so）：" + e.getMessage()
                        + "\n设备内存页大小 " + pageSize + " 字节"
                        + (pageSize > 4096 ? "；nodejs-mobile 18 的预编译库按 4 KB 对齐，此设备可能需要系统的 16 KB 兼容模式。" : "。"));
                return;
            }

            String entry = new File(project, "main.mjs").getAbsolutePath();
            String[] args = { "node", entry };
            // V8 needs a deep stack; Java threads default to ~1 MB.
            Thread node = new Thread(null, () -> {
                // The voices pass through this thread: behind a game it must not wait its turn.
                Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);
                int code = startNode(args, home.getAbsolutePath());
                fail(describeFailure(home, "Node 后端已退出（代码 " + code + "）"));
            }, "nodejs", 16L * 1024 * 1024);
            node.setDaemon(true);
            node.start();
            NativePlayback.start(app, home);

            String url = waitForServer(urlFile, errorFile);
            if (url == null) {
                synchronized (NodeRuntime.class) {
                    if (failure != null) return; // the Node thread already reported it
                }
                if (errorFile.exists()) fail(describeFailure(home, "Node 后端启动失败"));
                else fail(describeFailure(home, "Node 后端 " + (START_TIMEOUT_MS / 1000) + " 秒内没有启动"));
                return;
            }
            ready(url);
        } catch (Throwable t) {
            Log.e(TAG, "startup failed", t);
            fail("启动失败：" + t);
        }
    }

    private static synchronized void ready(String url) {
        readyUrl = url;
        for (Listener l : new ArrayList<>(listeners)) l.onReady(url);
        listeners.clear();
    }

    private static synchronized void fail(String message) {
        Log.e(TAG, message);
        if (readyUrl != null) return; // Node died after startup: the page shows its own disconnect
        if (failure != null) return;  // keep the first report
        failure = message;
        for (Listener l : new ArrayList<>(listeners)) l.onError(message);
        listeners.clear();
    }

    /** The reason Node stopped: main.mjs's error report, else the end of Node's log. */
    private static String describeFailure(File home, String headline) {
        StringBuilder out = new StringBuilder(headline).append("。\n\n");
        String error = readFileText(new File(home, ERROR_FILE));
        if (error != null && !error.isEmpty()) {
            out.append(error);
        } else {
            String tail = tail(new File(home, LOG_FILE), LOG_TAIL_LINES);
            out.append(tail == null || tail.isEmpty() ? "（Node 没有输出任何日志）" : "Node 最后的输出：\n" + tail);
        }
        out.append("\n\n完整日志：应用私有目录 files/").append(LOG_FILE).append("，或 logcat 标签 OTS3-NODE。");
        return out.toString();
    }

    private static String tail(File f, int lines) {
        String text = readFileText(f);
        if (text == null) return null;
        String[] all = text.split("\n");
        int from = Math.max(0, all.length - lines);
        StringBuilder out = new StringBuilder();
        for (int i = from; i < all.length; i++) out.append(all[i]).append('\n');
        String result = out.toString().trim();
        return result.length() > 6000 ? "…" + result.substring(result.length() - 6000) : result;
    }

    private static String waitForServer(File urlFile, File errorFile) throws InterruptedException {
        long deadline = System.currentTimeMillis() + START_TIMEOUT_MS;
        while (System.currentTimeMillis() < deadline) {
            synchronized (NodeRuntime.class) {
                if (failure != null) return null;
            }
            // main.mjs reports a startup error here even if Node itself keeps running.
            if (errorFile.length() > 0) {
                Thread.sleep(200); // let the write finish
                return null;
            }
            if (urlFile.exists()) {
                try {
                    String url = new String(Files.readAllBytes(urlFile.toPath()), StandardCharsets.UTF_8).trim();
                    if (url.startsWith("http://127.0.0.1:") && healthy(url)) return url;
                } catch (Exception ignored) {
                    // not ready yet
                }
            }
            Thread.sleep(150);
        }
        return null;
    }

    static boolean healthy(String url) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url + "/api/health").openConnection();
            c.setConnectTimeout(800);
            c.setReadTimeout(800);
            return c.getResponseCode() == 200;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** POST /api/disconnect so the server sees a clean leave before the process ends. */
    static void requestDisconnect(Context context) {
        String url = readyUrl;
        if (url == null) {
            try {
                File f = new File(context.getFilesDir(), "gui-url.txt");
                if (f.exists()) url = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8).trim();
            } catch (Exception ignored) {
                return;
            }
        }
        if (url == null || !url.startsWith("http://127.0.0.1:")) return;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url + "/api/disconnect").openConnection();
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setConnectTimeout(800);
            c.setReadTimeout(2000);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = c.getOutputStream()) {
                out.write("{}".getBytes(StandardCharsets.UTF_8));
            }
            c.getResponseCode();
        } catch (Exception e) {
            Log.w(TAG, "disconnect before exit failed: " + e);
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /* ---------------- assets ---------------- */

    private static String readAssetText(AssetManager assets, String path) {
        try (InputStream in = assets.open(path);
             BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            return r.readLine();
        } catch (Exception e) {
            return null;
        }
    }

    private static String readFileText(File f) {
        try {
            return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8).trim();
        } catch (Exception e) {
            return null;
        }
    }

    /** Copy assets/nodejs-project to private storage when the bundled version changed. */
    private static void copyAssetsIfChanged(AssetManager assets, File project) throws Exception {
        String bundled = readAssetText(assets, PROJECT + "/" + VERSION_FILE);
        if (bundled == null) throw new IllegalStateException("APK 里没有 Node 后端资源，请先运行 npm run android:prepare 再构建");
        String installed = readFileText(new File(project, VERSION_FILE));
        if (bundled.trim().equals(installed)) return;
        Log.i(TAG, "installing node project " + bundled + " (was " + installed + ")");
        deleteRecursively(project);
        copyAssetDir(assets, PROJECT, project);
        // The version stamp goes last, so an interrupted copy is redone next start.
        copyAssetFile(assets, PROJECT + "/" + VERSION_FILE, new File(project, VERSION_FILE));
    }

    private static void copyAssetDir(AssetManager assets, String from, File to) throws Exception {
        String[] children = assets.list(from);
        if (children == null || children.length == 0) {
            copyAssetFile(assets, from, to);
            return;
        }
        if (!to.isDirectory() && !to.mkdirs()) throw new IllegalStateException("无法创建目录 " + to);
        for (String child : children) {
            if (from.equals(PROJECT) && child.equals(VERSION_FILE)) continue; // copied last
            copyAssetDir(assets, from + "/" + child, new File(to, child));
        }
    }

    private static void copyAssetFile(AssetManager assets, String from, File to) throws Exception {
        File parent = to.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new IllegalStateException("无法创建目录 " + parent);
        try (InputStream in = assets.open(from); OutputStream out = new FileOutputStream(to)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        }
    }

    private static void deleteRecursively(File f) {
        if (!f.exists()) return;
        File[] children = f.listFiles();
        if (children != null) for (File c : children) deleteRecursively(c);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
