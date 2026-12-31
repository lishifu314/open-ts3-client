package com.opents3.client;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;

import java.util.ArrayList;
import java.util.List;

/** The page's file inputs: pick from the album or any file, or take a photo. */
final class FilePicker {
    private static final String TAG = "OTS3";

    private static final int MAX_FROM_ALBUM = 20;

    private final Activity activity;
    private final int requestCode;
    private final int askCode;
    private ValueCallback<Uri[]> callback;
    private Uri photo; // where the camera app was told to put the picture
    private WebChromeClient.FileChooserParams wanted; // while Android asks about the camera

    FilePicker(Activity activity, int requestCode, int askCode) {
        this.activity = activity;
        this.requestCode = requestCode;
        this.askCode = askCode;
    }

    boolean open(ValueCallback<Uri[]> next, WebChromeClient.FileChooserParams params) {
        answer(null); // the page waits for every request to be answered
        callback = next;
        // An app that may ask for the camera, for the codes, also needs it for the camera app.
        if (params.isCaptureEnabled() && Build.VERSION.SDK_INT >= 29 && !mayUseCamera()) {
            wanted = params;
            activity.requestPermissions(new String[] { Manifest.permission.CAMERA }, askCode);
            return true;
        }
        start(params);
        return true;
    }

    private boolean mayUseCamera() {
        return activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    /** The person has answered. Without the camera they can still pick a picture. */
    void onPermission() {
        WebChromeClient.FileChooserParams params = wanted;
        wanted = null;
        if (params != null && callback != null) start(params);
    }

    private void start(WebChromeClient.FileChooserParams params) {
        try {
            Intent camera = params.isCaptureEnabled() && mayUseCamera() ? cameraIntent() : null;
            activity.startActivityForResult(camera != null ? camera : pickIntent(params, true), requestCode);
            return;
        } catch (ActivityNotFoundException | SecurityException e) {
            Log.w(TAG, "no album or camera, any picker then: " + e);
            dropPhoto();
        }
        try {
            activity.startActivityForResult(pickIntent(params, false), requestCode);
        } catch (ActivityNotFoundException | SecurityException e) {
            Log.w(TAG, "no app to pick a file", e);
            answer(null);
        }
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

    private Intent pickIntent(WebChromeClient.FileChooserParams params, boolean mayBeAlbum) {
        List<String> types = new ArrayList<>();
        for (String given : params.getAcceptTypes()) for (String type : given.split(",")) if (type.contains("/")) types.add(type.trim());
        boolean many = params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
        boolean album = mayBeAlbum && !types.isEmpty();
        for (String type : types) album &= type.startsWith("image/") || type.startsWith("video/");
        if (album && Build.VERSION.SDK_INT >= 33) { // the phone's own album, which needs no permission
            Intent intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
            if (types.size() == 1) intent.setType(types.get(0));
            if (many) intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.min(MAX_FROM_ALBUM, MediaStore.getPickImagesMaxLimit()));
            return intent;
        }
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(types.size() == 1 ? types.get(0) : "*/*");
        if (types.size() > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many);
        return intent;
    }

    /** Null before Android 10: a new picture would need a storage permission, so pick one instead. */
    private Intent cameraIntent() {
        if (Build.VERSION.SDK_INT < 29) return null;
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, "ts3-" + System.currentTimeMillis() + ".jpg");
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
