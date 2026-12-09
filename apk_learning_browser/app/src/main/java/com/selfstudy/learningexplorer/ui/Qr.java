package com.selfstudy.learningexplorer.ui;

import android.graphics.Bitmap;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.EncodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.BitMatrix;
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

    private static String decode(LuminanceSource src) {
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
        QRCodeReader reader = new QRCodeReader();
        try {
            Result r = reader.decode(new BinaryBitmap(new HybridBinarizer(src)), hints);
            return r.getText();
        } catch (Exception e) {
            try {
                Result r = reader.decode(new BinaryBitmap(new HybridBinarizer(src.invert())), hints);
                return r.getText();
            } catch (Exception e2) {
                return null;
            }
        }
    }

    /** Decodes a QR code from a camera preview frame (NV21); null when none is found. */
    public static String fromFrame(byte[] nv21, int w, int h) {
        return decode(new PlanarYUVLuminanceSource(nv21, w, h, 0, 0, w, h, false));
    }

    /** Decodes a QR code from a picture (photo or screenshot); null when none is found. */
    public static String fromBitmap(Bitmap b) {
        Bitmap src = b;
        int max = Math.max(b.getWidth(), b.getHeight());
        if (max > 1600) src = Bitmap.createScaledBitmap(b, b.getWidth() * 1600 / max, b.getHeight() * 1600 / max, true);
        int[] px = new int[src.getWidth() * src.getHeight()];
        src.getPixels(px, 0, src.getWidth(), 0, 0, src.getWidth(), src.getHeight());
        return decode(new RGBLuminanceSource(src.getWidth(), src.getHeight(), px));
    }
}
