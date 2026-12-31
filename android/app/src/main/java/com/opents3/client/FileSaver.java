package com.opents3.client;

import android.annotation.TargetApi;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Saves a channel file from the local backend into the phone's Download folder, and drawn pictures into the album. */
final class FileSaver {
    private static final String TAG = "OTS3";

    private FileSaver() {}

    static void save(Activity activity, String url) {
        String path = Uri.parse(url).getQueryParameter("path");
        String name = path == null ? "" : path.substring(path.lastIndexOf('/') + 1).replaceAll("[\\\\:*?\"<>|\\p{Cntrl}]", "_");
        String title = name.isEmpty() ? "file" : name;
        toast(activity, "正在下载 " + title);
        new Thread(() -> {
            try {
                download(activity, url, title);
                toast(activity, "已保存到 下载：" + title);
            } catch (IOException | RuntimeException e) {
                Log.w(TAG, "download failed", e);
                toast(activity, "下载失败：" + e.getMessage());
            }
        }, "ots3-download").start();
    }

    /** A picture that the page has drawn, into the album; and on to another app, if it is to be sent. */
    static void picture(Activity activity, String name, byte[] png, boolean share) {
        if (Build.VERSION.SDK_INT < 29) { // the album would need a storage permission
            toast(activity, "这台手机的安卓太旧，存不了，截个屏吧");
            return;
        }
        String title = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        new Thread(() -> {
            try {
                Uri target = toAlbum(activity, title, png);
                if (!share) {
                    toast(activity, "存到相册了");
                    return;
                }
                Intent send = new Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, target)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                send.setClipData(ClipData.newRawUri("", target));
                activity.runOnUiThread(() -> activity.startActivity(Intent.createChooser(send, "发给")));
            } catch (IOException | RuntimeException e) {
                Log.w(TAG, "picture not saved", e);
                toast(activity, "没存成：" + e.getMessage());
            }
        }, "ots3-picture").start();
    }

    @TargetApi(29)
    private static Uri toAlbum(Activity activity, String name, byte[] png) throws IOException {
        ContentResolver resolver = activity.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/TSnow");
        Uri target = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (target == null) throw new IOException("不能写入相册");
        try (OutputStream out = resolver.openOutputStream(target)) {
            if (out == null) throw new IOException("不能写入相册");
            out.write(png);
        } catch (IOException | RuntimeException e) {
            resolver.delete(target, null, null); // no empty picture
            throw e;
        }
        return target;
    }

    private static void download(Activity activity, String url, String name) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            if (connection.getResponseCode() != 200) throw new IOException(errorText(connection));
            try (InputStream in = connection.getInputStream()) {
                if (Build.VERSION.SDK_INT >= 29) saveToDownloads(activity, name, in);
                else saveToAppFolder(activity, name, in);
            }
        } finally {
            connection.disconnect();
        }
    }

    private static void saveToDownloads(Activity activity, String name, InputStream in) throws IOException {
        ContentResolver resolver = activity.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, name);
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        Uri target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (target == null) throw new IOException("不能写入下载文件夹");
        boolean done = false;
        try {
            try (OutputStream out = resolver.openOutputStream(target)) {
                if (out == null) throw new IOException("不能写入下载文件夹");
                copy(in, out);
            }
            ContentValues finished = new ContentValues();
            finished.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(target, finished, null, null);
            done = true;
        } finally {
            if (!done) resolver.delete(target, null, null); // no half files
        }
    }

    /** Android 8 and 9: the shared folder would need a storage permission. */
    private static void saveToAppFolder(Activity activity, String name, InputStream in) throws IOException {
        File file = new File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name);
        try (OutputStream out = new FileOutputStream(file)) {
            copy(in, out);
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        for (int n = in.read(buffer); n != -1; n = in.read(buffer)) out.write(buffer, 0, n);
    }

    /** The backend answers {"error": "…"} in Chinese. */
    private static String errorText(HttpURLConnection connection) throws IOException {
        InputStream in = connection.getErrorStream();
        if (in == null) return "错误 " + connection.getResponseCode();
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        copy(in, body);
        try {
            return new JSONObject(body.toString("UTF-8")).getString("error");
        } catch (org.json.JSONException e) {
            return "错误 " + connection.getResponseCode();
        }
    }

    private static void toast(Activity activity, String text) {
        activity.runOnUiThread(() -> Toast.makeText(activity, text, Toast.LENGTH_SHORT).show());
    }
}
