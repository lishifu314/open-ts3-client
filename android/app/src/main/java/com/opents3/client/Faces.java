package com.opents3.client;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.util.Log;
import android.util.LruCache;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.UnsupportedEncodingException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Locale;

/** Round pictures for the notifications, the same as in the page: gui/ui/core.js avatar(). */
final class Faces {
    private static final String TAG = "OTS3";
    private static final int SIZE = 192;
    private static final int MAX_BYTES = 4 * 1024 * 1024;
    /** .avatar[data-tint] in gui/styles.css */
    private static final int[][] TINTS = {
        {0xff5fb2ff, 0xff2a63cf}, {0xff44c3c5, 0xff1a7a93}, {0xff8d98ff, 0xff4a4fd0}, {0xffbb97ff, 0xff7747ce},
        {0xffffb65a, 0xffd9702c}, {0xffff929b, 0xffc94257}, {0xff63d3a0, 0xff228a66},
    };

    private static final LruCache<String, Bitmap> KEPT = new LruCache<>(40);

    private Faces() {}

    /** The picture of someone, or the first letter of the nickname. Not on the main thread: it asks the backend. */
    static Bitmap of(String uid, String hash, String nick) {
        if (uid.isEmpty() || hash.isEmpty()) return letter(nick);
        String key = uid + " " + hash;
        Bitmap face = KEPT.get(key);
        if (face != null) return face;
        Bitmap picture = fetch(uid, hash);
        if (picture == null) return letter(nick);
        face = round(picture);
        KEPT.put(key, face);
        return face;
    }

    static Bitmap letter(String nick) {
        String key = "letter " + nick;
        Bitmap face = KEPT.get(key);
        if (face != null) return face;
        int[] tint = TINTS[tint(nick)];
        face = disc(tint[0], tint[1]);
        Paint words = new Paint(Paint.ANTI_ALIAS_FLAG);
        words.setColor(0xffffffff);
        words.setTextAlign(Paint.Align.CENTER);
        words.setTypeface(Typeface.DEFAULT_BOLD);
        words.setTextSize(SIZE * 0.44f);
        Paint.FontMetrics m = words.getFontMetrics();
        new Canvas(face).drawText(initial(nick), SIZE / 2f, SIZE / 2f - (m.ascent + m.descent) / 2, words);
        KEPT.put(key, face);
        return face;
    }

    /** Our channel: the snowflake of the app. */
    static Bitmap room(Context context) {
        Bitmap face = KEPT.get("#");
        if (face != null) return face;
        face = disc(0xff4b9bff, 0xff1d55c4);
        Drawable flake = context.getDrawable(R.drawable.ic_stat_snow);
        if (flake != null) {
            int edge = SIZE / 4;
            flake.mutate().setTint(0xffffffff);
            flake.setBounds(edge, edge, SIZE - edge, SIZE - edge);
            flake.draw(new Canvas(face));
        }
        KEPT.put("#", face);
        return face;
    }

    /** Same name, same colour, everywhere: tint() in gui/ui/core.js, with its 32 bits without a sign. */
    static int tint(String name) {
        long n = 0;
        for (int i = 0; i < name.length(); i += Character.charCount(name.codePointAt(i))) n = (n * 31 + name.codePointAt(i)) & 0xffffffffL;
        return (int) (n % 7);
    }

    static String initial(String name) {
        for (int i = 0; i < name.length(); i += Character.charCount(name.codePointAt(i))) {
            int c = name.codePointAt(i);
            if (Character.isLetterOrDigit(c)) return new String(Character.toChars(c)).toUpperCase(Locale.ROOT);
        }
        return "#";
    }

    private static Bitmap disc(int from, int to) {
        Bitmap face = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setShader(new LinearGradient(0, 0, SIZE * 0.6f, SIZE, from, to, Shader.TileMode.CLAMP));
        new Canvas(face).drawOval(new RectF(0, 0, SIZE, SIZE), paint);
        return face;
    }

    /** The middle of a picture, as a disc. */
    private static Bitmap round(Bitmap picture) {
        Bitmap face = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888);
        float scale = (float) SIZE / Math.min(picture.getWidth(), picture.getHeight());
        Matrix place = new Matrix();
        place.setScale(scale, scale);
        place.postTranslate((SIZE - picture.getWidth() * scale) / 2, (SIZE - picture.getHeight() * scale) / 2);
        BitmapShader shader = new BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
        shader.setLocalMatrix(place);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        paint.setShader(shader);
        new Canvas(face).drawOval(new RectF(0, 0, SIZE, SIZE), paint);
        return face;
    }

    /** The backend mostly has it already. A message must not wait long for a picture. */
    private static Bitmap fetch(String uid, String hash) {
        try {
            return load("/api/avatar?uid=" + URLEncoder.encode(uid, "UTF-8") + "&hash=" + URLEncoder.encode(hash, "UTF-8"), SIZE, 900);
        } catch (UnsupportedEncodingException e) {
            return null;
        }
    }

    /** A picture that the backend has, not much larger than `size`. Null when there is none. Not on the main thread. */
    static Bitmap load(String path, int size, int waitMs) {
        String url = NodeRuntime.url();
        if (url == null) return null;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url + path).openConnection();
            c.setConnectTimeout(400);
            c.setReadTimeout(waitMs);
            if (c.getResponseCode() != 200) return null;
            ByteArrayOutputStream all = new ByteArrayOutputStream();
            byte[] part = new byte[16 * 1024];
            try (InputStream in = c.getInputStream()) {
                for (int n = in.read(part); n != -1 && all.size() < MAX_BYTES; n = in.read(part)) all.write(part, 0, n);
            }
            byte[] data = all.toByteArray();
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, options);
            options.inJustDecodeBounds = false;
            options.inSampleSize = Math.max(1, Integer.highestOneBit(Math.max(1, Math.min(options.outWidth, options.outHeight) / size)));
            return BitmapFactory.decodeByteArray(data, 0, data.length, options);
        } catch (Exception e) {
            Log.d(TAG, "no picture: " + e);
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
