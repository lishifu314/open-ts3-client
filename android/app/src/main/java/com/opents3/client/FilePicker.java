package com.opents3.client;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;

/** The page's file inputs: pick files (avatar, channel files) or take a photo. */
final class FilePicker {
    private static final String TAG = "OTS3";

    private final Activity activity;
    private final int requestCode;
    private ValueCallback<Uri[]> callback;
    private Uri photo; // where the camera app was told to put the picture

    FilePicker(Activity activity, int requestCode) {
        this.activity = activity;
        this.requestCode = requestCode;
    }

    boolean open(ValueCallback<Uri[]> next, WebChromeClient.FileChooserParams params) {
        answer(null); // the page waits for every request to be answered
        callback = next;
        try {
            Intent camera = params.isCaptureEnabled() ? cameraIntent() : null;
            activity.startActivityForResult(camera != null ? camera : pickIntent(params), requestCode);
        } catch (ActivityNotFoundException | SecurityException e) {
            Log.w(TAG, "no app to pick a file", e);
            dropPhoto();
            answer(null);
        }
        return true;
    }

    void onResult(int resultCode, Intent data) {
        Uri taken = photo;
        if (resultCode != Activity.RESULT_OK) {
            dropPhoto();
            answer(null);
            return;
        }
        photo = null;
        if (taken != null) {
            answer(new Uri[] { taken });
            return;
        }
        ClipData clip = data == null ? null : data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            Uri[] many = new Uri[clip.getItemCount()];
            for (int i = 0; i < many.length; i += 1) many[i] = clip.getItemAt(i).getUri();
            answer(many);
        } else {
            answer(data == null || data.getData() == null ? null : new Uri[] { data.getData() });
        }
    }

    private Intent pickIntent(WebChromeClient.FileChooserParams params) {
        String[] accept = params.getAcceptTypes();
        String type = accept != null && accept.length == 1 && accept[0].contains("/") ? accept[0] : "*/*";
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(type);
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
        return intent;
    }

    /** Null before Android 10: a new picture would need a storage permission, so pick one instead. */
    private Intent cameraIntent() {
        if (Build.VERSION.SDK_INT < 29) return null;
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, "ts3-avatar-" + System.currentTimeMillis() + ".jpg");
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
        photo = activity.getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (photo == null) return null;
        Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        intent.putExtra(MediaStore.EXTRA_OUTPUT, photo);
        intent.setClipData(ClipData.newRawUri("", photo));
        intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return intent;
    }

    /** No picture was taken: do not leave an empty one in the gallery. */
    private void dropPhoto() {
        Uri empty = photo;
        photo = null;
        if (empty == null) return;
        try {
            activity.getContentResolver().delete(empty, null, null);
        } catch (RuntimeException e) {
            Log.w(TAG, "could not remove the empty photo", e);
        }
    }

    private void answer(Uri[] files) {
        ValueCallback<Uri[]> waiting = callback;
        callback = null;
        if (waiting != null) waiting.onReceiveValue(files);
    }
}
