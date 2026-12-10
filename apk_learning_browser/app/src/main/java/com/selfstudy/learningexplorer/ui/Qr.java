package com.selfstudy.learningexplorer.ui;

import android.graphics.Bitmap;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.Binarizer;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.EncodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.common.GlobalHistogramBinarizer;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

import java.util.EnumMap;
import java.util.Map;

/** QR code generation and decoding with ZXing (offline). */
public final class Qr {
    private Qr() {}

    public static Bitmap encode(String text, int sizePx, boolean highCorrection) {
        try {
            Map<EncodeHintType, Object> hints = new EnumMap<>(EncodeHintType.class);
            hints.put(EncodeHintType.ERROR_CORRECTION, highCorrection ? ErrorCorrectionLevel.M : ErrorCorrectionLevel.L);
            hints.put(EncodeHintType.MARGIN, 1);
            hints.put(EncodeHintType.CHARACTER_SET, "UTF-8");
            BitMatrix m = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, sizePx, sizePx, hints);
            int w = m.getWidth();
            int h = m.getHeight();
            int[] px = new int[w * h];
            for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) px[y * w + x] = m.get(x, y) ? 0xFF000000 : 0xFFFFFFFF;
            Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            b.setPixels(px, 0, w, 0, 0, w, h);
            return b;
        } catch (Exception e) {
            throw new IllegalStateException("The QR code could not be created.", e);
        }
    }

    private static Map<DecodeHintType, Object> hints(boolean pure) {
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(pure ? DecodeHintType.PURE_BARCODE : DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
        return hints;
    }

    private static String attempt(Binarizer binarizer, boolean pure) {
        try {
            return new QRCodeReader().decode(new BinaryBitmap(binarizer), hints(pure)).getText();
        } catch (Exception e) {
            return null;
        }
    }

    /** Camera frames: the quick attempts only (most frames hold no code). */
    private static String decode(LuminanceSource src) {
        String r = attempt(new HybridBinarizer(src), false);
        return r != null ? r : attempt(new HybridBinarizer(src.invert()), false);
    }

    /**
     * Pictures (BMP/PNG QR images from the license generator, photos,
     * screenshots). ZXing's detector misreads some clean, computer-made
     * codes (FormatException), so the pure-barcode reader and a second
     * binarizer are tried as well.
     */
    private static String decodePicture(LuminanceSource src) {
        String r = attempt(new HybridBinarizer(src), false);
        if (r == null) r = attempt(new HybridBinarizer(src), true);
        if (r == null) r = attempt(new GlobalHistogramBinarizer(src), false);
        if (r == null) r = attempt(new GlobalHistogramBinarizer(src), true);
        if (r == null) {
            LuminanceSource inv = src.invert();
            r = attempt(new HybridBinarizer(inv), false);
            if (r == null) r = attempt(new HybridBinarizer(inv), true);
        }
        return r;
    }

    /** Decodes a QR code from ARGB pixels with all picture strategies (also used by the unit tests). */
    public static String fromPixels(int[] argb, int w, int h) {
        return decodePicture(new RGBLuminanceSource(w, h, argb));
    }

    private static String decodeBitmap(Bitmap b) {
        int[] px = new int[b.getWidth() * b.getHeight()];
        b.getPixels(px, 0, b.getWidth(), 0, 0, b.getWidth(), b.getHeight());
        return decodePicture(new RGBLuminanceSource(b.getWidth(), b.getHeight(), px));
    }

    private static Bitmap scaled(Bitmap b, double f) {
        return Bitmap.createScaledBitmap(b, Math.max(1, (int) (b.getWidth() * f)), Math.max(1, (int) (b.getHeight() * f)), true);
    }

    /** Decodes a QR code from a camera preview frame (NV21); null when none is found. */
    public static String fromFrame(byte[] nv21, int w, int h) {
        return decode(new PlanarYUVLuminanceSource(nv21, w, h, 0, 0, w, h, false));
    }

    /** Decodes a QR code from a picture (photo, screenshot or QR image file); null when none is found. */
    public static String fromBitmap(Bitmap b) {
        Bitmap src = b;
        int max = Math.max(b.getWidth(), b.getHeight());
        if (max > 1600) src = scaled(b, 1600.0 / max);
        String r = decodeBitmap(src);
        // A smaller copy smooths noise; a larger one helps tiny modules.
        if (r == null && Math.max(src.getWidth(), src.getHeight()) >= 400) r = decodeBitmap(scaled(src, 0.5));
        if (r == null && Math.max(src.getWidth(), src.getHeight()) <= 1200) r = decodeBitmap(scaled(src, 2));
        return r;
    }
}
