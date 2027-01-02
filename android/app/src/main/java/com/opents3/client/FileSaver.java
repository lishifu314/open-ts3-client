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

import java.io.IOException;
import java.io.OutputStream;

/** Pictures that the page has drawn, into the album. Files from the chat: ChatFiles. */
final class FileSaver {
    private static final String TAG = "OTS3";

    private FileSaver() {}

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

    private static void toast(Activity activity, String text) {
        activity.runOnUiThread(() -> Toast.makeText(activity, text, Toast.LENGTH_SHORT).show());
    }
}
