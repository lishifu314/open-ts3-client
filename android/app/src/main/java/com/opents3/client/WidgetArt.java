package com.opents3.client;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.os.Build;

import java.util.List;

/** The pictures of the widgets: Widgets.java. scripts/preview-widgets.py draws the same for looking at it. */
final class WidgetArt {
    private static final int FACE = 96;
    private static final float SHARP = 2f; // pixels for each dp: they are sent to the home screen each time
    private static Bitmap flake;

    private WidgetArt() {}

    /** The night, or the colours of the cover, with the snowflake of the app in it. `whole`: the cover itself, for the small one. */
    static Bitmap back(Context context, int width, int height, Bitmap cover, boolean whole) {
        float w = width * SHARP;
        float h = height * SHARP;
        Bitmap all = Bitmap.createBitmap(Math.round(w), Math.round(h), Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(all);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        if (cover != null) {
            Bitmap soft = blurred(cover);
            ColorMatrix strong = new ColorMatrix();
            strong.setSaturation(1.35f);
            paint.setColorFilter(new ColorMatrixColorFilter(strong));
            fill(canvas, soft, w, h, paint);
            paint.setColorFilter(null);
            if (whole) {
                int layer = canvas.saveLayer(0, 0, w, h, null);
                fill(canvas, cover, w, h, paint);
                paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.DST_IN));
                paint.setShader(new LinearGradient(0, h * 0.42f, 0, h * 0.78f, 0xff000000, 0x00000000, Shader.TileMode.CLAMP));
                canvas.drawRect(0, 0, w, h, paint);
                paint.setXfermode(null);
                canvas.restoreToCount(layer);
            }
            paint.setShader(whole
                    ? new LinearGradient(0, 0, 0, h, new int[] {0x59050a18, 0x14050a18, 0x73050a18, 0xb8050a18}, new float[] {0, 0.34f, 0.62f, 1}, Shader.TileMode.CLAMP)
                    : new LinearGradient(0, 0, 0, h, 0x66050a18, 0xa8050a18, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, w, h, paint);
        } else {
            paint.setShader(new LinearGradient(0, 0, w * 0.4f, h, 0xff16305f, 0xff070f22, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, w, h, paint);
            paint.setShader(new RadialGradient(w * 0.12f, 0, Math.max(w * 0.6f, h), 0x805f9cff, 0x005f9cff, Shader.TileMode.CLAMP));
            canvas.drawRect(0, 0, w, h, paint);
        }
        paint.setShader(null);
        if (cover == null || !whole) {
            if (flake == null) flake = BitmapFactory.decodeResource(context.getResources(), R.drawable.widget_flake);
            float size = whole ? h * 1.15f : Math.max(h * 1.35f, 190 * SHARP);
            float x = whole ? w * 0.68f : w - size * 0.34f;
            float y = whole ? h * 0.30f : h * 0.36f;
            paint.setAlpha(cover == null ? 72 : 50);
            canvas.drawBitmap(flake, null, new RectF(x - size / 2, y - size / 2, x + size / 2, y + size / 2), paint);
            paint.setAlpha(255);
        }
        // Round, and with a light edge as everything of glass here.
        float corner = corner(context) * SHARP;
        Bitmap round = Bitmap.createBitmap(all.getWidth(), all.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas out = new Canvas(round);
        paint.setShader(new BitmapShader(all, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        out.drawRoundRect(0, 0, w, h, corner, corner, paint);
        paint.setShader(new LinearGradient(0, 0, 0, h, 0x52ffffff, 0x17ffffff, Shader.TileMode.CLAMP));
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(SHARP);
        out.drawRoundRect(SHARP / 2, SHARP / 2, w - SHARP / 2, h - SHARP / 2, corner - SHARP / 2, corner - SHARP / 2, paint);
        all.recycle();
        return round;
    }

    /** In dp: what the home screen gives all widgets. */
    private static float corner(Context context) {
        if (Build.VERSION.SDK_INT < 31) return 24;
        return Math.max(16, Math.min(32, context.getResources().getDimension(android.R.dimen.system_app_widget_background_radius) / context.getResources().getDisplayMetrics().density));
    }

    private static void fill(Canvas canvas, Bitmap picture, float w, float h, Paint paint) {
        float scale = Math.max(w / picture.getWidth(), h / picture.getHeight());
        Matrix place = new Matrix();
        place.setScale(scale, scale);
        place.postTranslate((w - picture.getWidth() * scale) / 2, (h - picture.getHeight() * scale) / 2);
        canvas.drawBitmap(picture, place, paint);
    }

    static Bitmap cover(Bitmap picture) {
        int size = 240;
        Bitmap round = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        float scale = (float) size / Math.min(picture.getWidth(), picture.getHeight());
        Matrix place = new Matrix();
        place.setScale(scale, scale);
        place.postTranslate((size - picture.getWidth() * scale) / 2, (size - picture.getHeight() * scale) / 2);
        BitmapShader shader = new BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
        shader.setLocalMatrix(place);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        paint.setShader(shader);
        new Canvas(round).drawRoundRect(0, 0, size, size, size * 0.17f, size * 0.17f, paint);
        return round;
    }

    /** The first few, each a little over the last one, and how many more there are. */
    static Bitmap faces(List<String[]> who, int people, int most) {
        int more = people - Math.min(who.size(), most);
        int count = Math.min(who.size(), more == 1 && who.size() > most ? most + 1 : most);
        more = people - count;
        float step = FACE * 0.72f;
        float gap = FACE * 0.055f;
        Bitmap all = Bitmap.createBitmap(Math.round(FACE + step * (count - 1 + (more > 0 ? 1 : 0))), FACE, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(all);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        Paint hole = new Paint(Paint.ANTI_ALIAS_FLAG);
        hole.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
        for (int i = 0; i < count + (more > 0 ? 1 : 0); i++) {
            float x = step * i;
            if (i > 0) canvas.drawCircle(x + FACE / 2f, FACE / 2f, FACE / 2f + gap, hole);
            RectF place = new RectF(x, 0, x + FACE, FACE);
            if (i < count) {
                String[] one = who.get(i);
                canvas.drawBitmap(Faces.of(one[0], one[1], one[2]), null, place, paint);
                continue;
            }
            paint.setColor(0x40cfe2ff);
            canvas.drawOval(place, paint);
            paint.setColor(0xffffffff);
            paint.setTextAlign(Paint.Align.CENTER);
            paint.setTypeface(Typeface.DEFAULT_BOLD);
            paint.setTextSize(FACE * (more > 99 ? 0.30f : 0.36f));
            Paint.FontMetrics m = paint.getFontMetrics();
            canvas.drawText("+" + more, x + FACE / 2f, FACE / 2f - (m.ascent + m.descent) / 2, paint);
        }
        return all;
    }

    /** Small, blurred by hand, and large again: works on every Android, and is quick. */
    private static Bitmap blurred(Bitmap picture) {
        int n = 48;
        int side = Math.min(picture.getWidth(), picture.getHeight());
        Bitmap middle = Bitmap.createBitmap(picture, (picture.getWidth() - side) / 2, (picture.getHeight() - side) / 2, side, side);
        Bitmap small = Bitmap.createScaledBitmap(middle, n, n, true);
        int[] px = new int[n * n];
        small.getPixels(px, 0, n, 0, 0, n, n);
        for (int pass = 0; pass < 3; pass++) {
            px = across(px, n, 5);
            px = across(px, n, 5);
        }
        Bitmap soft = Bitmap.createBitmap(px, n, n, Bitmap.Config.ARGB_8888);
        return Bitmap.createScaledBitmap(soft, n * 6, n * 6, true);
    }

    /** The mean of a row's neighbours, turned: twice is both ways. */
    private static int[] across(int[] px, int n, int r) {
        int[] out = new int[px.length];
        for (int y = 0; y < n; y++) {
            for (int x = 0; x < n; x++) {
                int red = 0;
                int green = 0;
                int blue = 0;
                for (int d = -r; d <= r; d++) {
                    int p = px[y * n + Math.max(0, Math.min(n - 1, x + d))];
                    red += p >> 16 & 255;
                    green += p >> 8 & 255;
                    blue += p & 255;
                }
                int all = 2 * r + 1;
                out[x * n + y] = 0xff000000 | red / all << 16 | green / all << 8 | blue / all;
            }
        }
        return out;
    }
}
