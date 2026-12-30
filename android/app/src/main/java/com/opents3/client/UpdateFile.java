package com.opents3.client;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/** Lets Android's installer read the one file with the new version, and nothing else of ours. */
public class UpdateFile extends ContentProvider {
    static final String TYPE = "application/vnd.android.package-archive";

    static Uri uri(Context context, String name) {
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".update").appendPath(name).build();
    }

    /** Where src/gui/updates.mjs puts it, or null. */
    static File find(Context context, String name) {
        if (name == null || !name.matches("open-ts3-client-[0-9A-Za-z._-]{1,60}-android\\.apk")) return null;
        File file = new File(context.getFilesDir(), ".open-ts3-client/updates/" + name);
        return file.isFile() ? file : null;
    }

    private File file(Uri uri) throws FileNotFoundException {
        Context context = getContext();
        File file = context == null ? null : find(context, uri.getLastPathSegment());
        if (file == null) throw new FileNotFoundException(String.valueOf(uri));
        return file;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("read only");
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        try {
            File file = file(uri);
            MatrixCursor row = new MatrixCursor(new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE });
            row.addRow(new Object[] { file.getName(), file.length() });
            return row;
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return TYPE; }
    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String selection, String[] args) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { return 0; }
}
