package com.opents3.client;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Log;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * What another program shares with us: words, or files. The page asks what to do
 * with it (gui/ui/share-in.js) and reads the files from here, at /shared/<number>.
 * They are not copied: Android lets us read them as long as this screen lives.
 */
final class ShareIn {
    static final String PATH = "/shared/";
    private static final String TAG = "OTS3";
    private static final int MOST = 9;

    private final Context context;
    private final List<Uri> files = new ArrayList<>(); // guarded by itself: the page reads on another thread
    private String waiting; // for the page, until it is there

    ShareIn(Context context) {
        this.context = context;
    }

    /** True when this is something that was shared. */
    @SuppressWarnings("deprecation") // the newer calls need Android 13
    boolean understand(Intent intent) {
        String action = intent.getAction();
        boolean many = Intent.ACTION_SEND_MULTIPLE.equals(action);
        if (!many && !Intent.ACTION_SEND.equals(action)) return false;
        List<Uri> given = new ArrayList<>();
        try {
            if (many) {
                List<Uri> all = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class) : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (all != null) given.addAll(all);
            } else {
                Uri one = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one != null) given.add(one);
            }
        } catch (RuntimeException e) { // made of something that we do not know
            Log.w(TAG, "shared: " + e);
        }
        CharSequence words = null;
        try {
            words = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        } catch (RuntimeException e) {
            Log.w(TAG, "shared words: " + e);
        }
        JSONArray list = new JSONArray();
        synchronized (files) {
            files.clear();
            for (Uri uri : given) {
                // Only what a program offers for reading, and never something of our own.
                if (files.size() == MOST || uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) || String.valueOf(uri.getAuthority()).startsWith(context.getPackageName())) continue;
                files.add(uri);
                try {
                    list.put(about(uri, files.size() - 1));
                } catch (JSONException e) {
                    // cannot happen
                }
            }
        }
        try {
            waiting = new JSONObject().put("text", words == null ? "" : words.toString()).put("files", list).put("left", Math.max(0, given.size() - list.length())).toString();
        } catch (JSONException e) {
            waiting = null;
        }
        return true;
    }

    /** Once, for the page. */
    String take() {
        String now = waiting;
        waiting = null;
        return now;
    }

    private JSONObject about(Uri uri, int number) throws JSONException {
        String name = "";
        long size = -1;
        try (Cursor c = context.getContentResolver().query(uri, new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int s = c.getColumnIndex(OpenableColumns.SIZE);
                if (n >= 0 && !c.isNull(n)) name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "shared file: " + e);
        }
        return new JSONObject().put("url", PATH + number + "?" + System.currentTimeMillis()).put("name", name).put("size", size).put("type", type(uri));
    }

    private String type(Uri uri) {
        try {
            String type = context.getContentResolver().getType(uri);
            return type == null ? "" : type;
        } catch (RuntimeException e) {
            return "";
        }
    }

    /** On a thread of the WebView. */
    WebResourceResponse read(String path) {
        Uri uri = null;
        try {
            int number = Integer.parseInt(path.substring(PATH.length()));
            synchronized (files) {
                if (number >= 0 && number < files.size()) uri = files.get(number);
            }
            InputStream in = uri == null ? null : context.getContentResolver().openInputStream(uri);
            if (in != null) {
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-store");
                String type = type(uri);
                return new WebResourceResponse(type.isEmpty() ? "application/octet-stream" : type, null, 200, "OK", headers, in);
            }
        } catch (Exception e) { // the other program has taken it back
            Log.w(TAG, "shared file not read: " + e);
        }
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }
}
