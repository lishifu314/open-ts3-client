package com.opents3.client;

import android.annotation.TargetApi;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.MimeTypeMap;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Files from the chat, for gui/ui/file-view.js: shown by another app of the
 * phone, sent on to one, or kept where the user finds them again. To be looked
 * at, a file goes into our cache only.
 */
final class ChatFiles {
    private static final String TAG = "OTS3";
    private static final long KEPT_IN_CACHE_MS = 2L * 24 * 3600 * 1000;
    private static final String FOLDER = "TSnow";

    private final Activity activity;
    private final WebView gui;
    private final Set<Integer> stopped = ConcurrentHashMap.newKeySet();

    ChatFiles(Activity activity, WebView gui) {
        this.activity = activity;
        this.gui = gui;
    }

    /** What the page asks for, and how it went. */
    private static final class Job {
        int id;
        String what;
        String url;
        String name;
        String version;
        long size;
    }

    private static final class Stopped extends IOException {
        private static final long serialVersionUID = 1;
    }

    void call(String json) {
        JSONObject m;
        try {
            m = new JSONObject(json);
        } catch (JSONException e) {
            return;
        }
        Job job = new Job();
        job.id = m.optInt("id");
        job.what = m.optString("what");
        job.url = m.optString("url");
        job.name = clean(m.optString("name"));
        job.version = m.optString("version");
        job.size = m.optLong("size");
        if (job.what.equals("stop")) {
            stopped.add(job.id);
            return;
        }
        new Thread(() -> {
            try {
                if (job.what.equals("folder")) folder(job);
                else if (job.what.equals("again")) again(job, Uri.parse(m.optString("uri")));
                else if (!job.url.matches("http://127\\.0\\.0\\.1:\\d+/api/file\\?.*")) throw new IOException("地址不对");
                else if (job.what.equals("keep")) keep(job);
                else if (isInstaller(job.name)) throw new IOException("安装包不能直接打开");
                else hand(job);
            } catch (Stopped e) {
                tell(job, "stopped", null, null);
            } catch (IOException | RuntimeException e) {
                Log.w(TAG, "file: " + job.what, e);
                tell(job, "failed", "why", e.getMessage() == null ? "没成功" : e.getMessage());
            } finally {
                stopped.remove(job.id);
            }
        }, "ots3-file").start();
    }

    private static boolean isInstaller(String name) { return name.toLowerCase(Locale.ROOT).matches(".*\\.(apk|apks|xapk|apkm)"); }

    private static String clean(String name) {
        String plain = name.substring(name.lastIndexOf('/') + 1).replaceAll("[\\\\:*?\"<>|\\p{Cntrl}]", "_").replaceAll("^\\.+", "_");
        return plain.isEmpty() ? "file" : plain;
    }

    static String typeOf(String name) {
        int dot = name.lastIndexOf('.');
        String type = dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
        return type == null ? "application/octet-stream" : type;
    }

    private void tell(Job job, String phase, String key, Object value) {
        JSONObject m = new JSONObject();
        try {
            m.put("id", job.id).put("phase", phase);
            if (key != null) m.put(key, value);
        } catch (JSONException e) {
            return;
        }
        tell(m);
    }

    private void tell(JSONObject m) {
        activity.runOnUiThread(() -> gui.evaluateJavascript("window.__ots3File&&window.__ots3File(" + m + ")", null));
    }

    /* ---------------- looking at it, sending it on ---------------- */

    private void hand(Job job) throws IOException {
        File all = OpenedFile.folder(activity);
        File[] old = all.listFiles();
        if (old != null) for (File dir : old) if (System.currentTimeMillis() - dir.lastModified() > KEPT_IN_CACHE_MS) remove(dir);
        File dir = new File(all, key(job.url + "|" + job.version));
        File file = new File(dir, job.name);
        if (!file.isFile() || job.size > 0 && file.length() != job.size) {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("手机里没有地方放了");
            File part = new File(dir, ".part-" + job.id);
            try (OutputStream out = new FileOutputStream(part)) {
                fetch(job, out);
            } catch (IOException | RuntimeException e) {
                part.delete();
                throw e;
            }
            if (!part.renameTo(file)) throw new IOException("手机里没有地方放了");
        }
        dir.setLastModified(System.currentTimeMillis());
        if (stopped.contains(job.id)) throw new Stopped();
        show(job, OpenedFile.uri(activity, file), job.what.equals("send"));
    }

    private void show(Job job, Uri uri, boolean send) {
        String type = typeOf(job.name);
        boolean known = !type.equals("application/octet-stream");
        Intent intent = send
                ? new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri)
                : new Intent(Intent.ACTION_VIEW).setDataAndType(uri, known ? type : "*/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setClipData(ClipData.newRawUri("", uri));
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(send ? Intent.createChooser(intent, "发给") : known ? intent : Intent.createChooser(intent, "用什么打开"));
                tell(job, "opened", null, null);
            } catch (ActivityNotFoundException e) {
                tell(job, "failed", "why", "手机上没有能打开这种文件的软件");
            } catch (RuntimeException e) { // an app that may not be started from here
                Log.w(TAG, "file not opened", e);
                tell(job, "failed", "why", "那个软件打不开它");
            }
        });
    }

    private static void remove(File dir) {
        File[] files = dir.listFiles();
        if (files != null) for (File file : files) file.delete();
        dir.delete();
    }

    private static String key(String text) {
        try {
            byte[] sum = MessageDigest.getInstance("SHA-256").digest(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 16; i++) hex.append(String.format(Locale.ROOT, "%02x", sum[i]));
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /* ---------------- keeping it ---------------- */

    private void keep(Job job) throws IOException {
        String type = typeOf(job.name);
        boolean spoken = job.name.startsWith("语音-");
        boolean picture = type.startsWith("image/");
        boolean video = type.startsWith("video/") && !spoken;
        if (Build.VERSION.SDK_INT < 29) { // the shared folders would need a storage permission
            File file = new File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), job.name);
            try (OutputStream out = new FileOutputStream(file)) {
                fetch(job, out);
            }
            kept(job, "", "Android/data/" + activity.getPackageName() + "/files/Download", job.name);
            return;
        }
        if (picture || video) {
            Uri album = picture ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI : MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
            Uri target = null;
            try {
                target = place(album, (picture ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_MOVIES) + "/" + FOLDER, job.name, type);
            } catch (RuntimeException e) { // not a kind that this album takes
                Log.w(TAG, "album", e);
            }
            if (target != null) {
                fill(job, target, "相册");
                return;
            }
        }
        fill(job, place(MediaStore.Downloads.EXTERNAL_CONTENT_URI, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER, job.name, null), "下载/" + FOLDER);
    }

    @TargetApi(29)
    private Uri place(Uri into, String folder, String name, String type) {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, folder);
        if (type != null) values.put(MediaStore.MediaColumns.MIME_TYPE, type);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        return activity.getContentResolver().insert(into, values);
    }

    @TargetApi(29)
    private void fill(Job job, Uri target, String where) throws IOException {
        if (target == null) throw new IOException("不能写入下载文件夹");
        ContentResolver resolver = activity.getContentResolver();
        boolean done = false;
        try {
            try (OutputStream out = resolver.openOutputStream(target)) {
                if (out == null) throw new IOException("不能写入下载文件夹");
                fetch(job, out);
            }
            ContentValues finished = new ContentValues();
            finished.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(target, finished, null, null);
            done = true;
        } finally {
            if (!done) resolver.delete(target, null, null); // no half files
        }
        String name = job.name; // another one of this name makes it "… (1)"
        try (Cursor cursor = resolver.query(target, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) name = cursor.getString(0);
        } catch (RuntimeException e) {
            Log.w(TAG, "name of a kept file", e);
        }
        kept(job, target.toString(), where, name);
    }

    private void kept(Job job, String uri, String where, String name) {
        try {
            tell(new JSONObject().put("id", job.id).put("phase", "kept").put("uri", uri).put("where", where).put("name", name));
        } catch (JSONException e) {
            Log.w(TAG, "kept", e);
        }
    }

    /** A file that was kept earlier. */
    private void again(Job job, Uri uri) throws IOException {
        if (!"content".equals(uri.getScheme()) || !MediaStore.AUTHORITY.equals(uri.getAuthority())) throw new IOException("地址不对");
        try (ParcelFileDescriptor file = activity.getContentResolver().openFileDescriptor(uri, "r")) {
            if (file == null) throw new IOException("gone");
        } catch (IOException | SecurityException e) {
            tell(job, "gone", null, null);
            return;
        }
        if (isInstaller(job.name)) throw new IOException("安装包不能直接打开");
        show(job, uri, false);
    }

    private void folder(Job job) {
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS));
                tell(job, "opened", null, null);
            } catch (RuntimeException e) {
                tell(job, "failed", "why", "这台手机打不开下载列表，到“文件管理”里找");
            }
        });
    }

    /* ---------------- from the local backend ---------------- */

    private void fetch(Job job, OutputStream out) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(job.url).openConnection();
        try {
            if (connection.getResponseCode() != 200) throw new IOException(errorText(connection));
            long all = Math.max(job.size, connection.getContentLengthLong());
            long done = 0;
            long told = 0;
            byte[] buffer = new byte[64 * 1024];
            try (InputStream in = connection.getInputStream()) {
                for (int n = in.read(buffer); n != -1; n = in.read(buffer)) {
                    if (stopped.contains(job.id)) throw new Stopped();
                    out.write(buffer, 0, n);
                    done += n;
                    long now = System.currentTimeMillis();
                    if (all <= 0 || now - told < 200) continue;
                    told = now;
                    tell(job, "loading", "part", Math.min(1, (double) done / all));
                }
            }
        } finally {
            connection.disconnect();
        }
    }

    /** The backend answers {"error": "…"} in Chinese. */
    private static String errorText(HttpURLConnection connection) throws IOException {
        InputStream in = connection.getErrorStream();
        if (in == null) return "错误 " + connection.getResponseCode();
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        for (int n = in.read(buffer); n != -1; n = in.read(buffer)) body.write(buffer, 0, n);
        try {
            return new JSONObject(body.toString("UTF-8")).getString("error");
        } catch (JSONException e) {
            return "错误 " + connection.getResponseCode();
        }
    }
}
