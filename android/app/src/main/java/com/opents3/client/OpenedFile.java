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

/** Lets the app that the user picked read the one file from the chat that it was given: cache/opened/<key>/<name>. */
public class OpenedFile extends ContentProvider {
    static File folder(Context context) { return new File(context.getCacheDir(), "opened"); }

    static Uri uri(Context context, File file) {
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".opened")
                .appendPath(file.getParentFile().getName()).appendPath(file.getName()).build();
    }

    private File file(Uri uri) throws FileNotFoundException {
        Context context = getContext();
        java.util.List<String> parts = uri.getPathSegments();
        if (context == null || parts.size() != 2 || !parts.get(0).matches("[0-9a-f]{32}") || parts.get(1).contains("/") || parts.get(1).startsWith(".")) {
            throw new FileNotFoundException(String.valueOf(uri));
        }
        File file = new File(new File(folder(context), parts.get(0)), parts.get(1));
        if (!file.isFile()) throw new FileNotFoundException(String.valueOf(uri));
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
            String[] columns = projection != null ? projection : new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
            Object[] row = new Object[columns.length];
            for (int i = 0; i < columns.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) row[i] = file.getName();
                else if (OpenableColumns.SIZE.equals(columns[i])) row[i] = file.length();
            }
            MatrixCursor cursor = new MatrixCursor(columns);
            cursor.addRow(row);
            return cursor;
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return ChatFiles.typeOf(String.valueOf(uri.getLastPathSegment())); }
    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String selection, String[] args) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { return 0; }
}
