package com.selfstudy.learningexplorer.ui;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;

/**
 * QR images (BMP) saved by the QR License Number Generator. ZXing's normal
 * detector throws FormatException on some of these clean, computer-made codes
 * ("No QR code was found in the image" on the phone); the picture decoder
 * falls back to the pure-barcode reader.
 */
public class QrImageTest {
    private static int u16(byte[] b, int o) {
        return (b[o] & 0xFF) | (b[o + 1] & 0xFF) << 8;
    }

    private static int i32(byte[] b, int o) {
        return (b[o] & 0xFF) | (b[o + 1] & 0xFF) << 8 | (b[o + 2] & 0xFF) << 16 | b[o + 3] << 24;
    }

    /** 24-bit uncompressed BMP (what the generator writes) as ARGB pixels; [0] = {w, h}. */
    private static int[][] readBmp(String name) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream in = QrImageTest.class.getClassLoader().getResourceAsStream("fixtures/" + name)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        }
        byte[] b = out.toByteArray();
        int off = i32(b, 10), w = i32(b, 18), hRaw = i32(b, 22), bpp = u16(b, 28);
        if (bpp != 24) throw new IllegalStateException("bpp " + bpp);
        int h = Math.abs(hRaw);
        int row = (w * 3 + 3) / 4 * 4;
        int[] px = new int[w * h];
        for (int y = 0; y < h; y++) {
            int src = off + (hRaw > 0 ? h - 1 - y : y) * row;
            for (int x = 0; x < w; x++) {
                int p = src + x * 3;
                px[y * w + x] = 0xFF000000 | (b[p + 2] & 0xFF) << 16 | (b[p + 1] & 0xFF) << 8 | (b[p] & 0xFF);
            }
        }
        return new int[][] {{w, h}, px};
    }

    /** Half size by averaging 2x2 blocks (a smaller, smoothed copy, like a resized picture). */
    private static int[][] half(int[][] img) {
        int w = img[0][0], h = img[0][1], nw = w / 2, nh = h / 2;
        int[] px = new int[nw * nh];
        for (int y = 0; y < nh; y++)
            for (int x = 0; x < nw; x++) {
                int g = 0;
                for (int dy = 0; dy < 2; dy++) for (int dx = 0; dx < 2; dx++) g += img[1][(y * 2 + dy) * w + x * 2 + dx] & 0xFF;
                g /= 4;
                px[y * nw + x] = 0xFF000000 | g << 16 | g << 8 | g;
            }
        return new int[][] {{nw, nh}, px};
    }

    private static String decode(int[][] img) {
        return Qr.fromPixels(img[1], img[0][0], img[0][1]);
    }

    @Test
    public void licenseBmpFromGeneratorDecodes() throws Exception {
        int[][] img = readBmp("generator-license-qr.bmp");
        String t = decode(img);
        assertNotNull("license BMP", t);
        assertTrue(t, t.startsWith("SLSP3."));
        String small = decode(half(img));
        assertNotNull("license BMP at half size", small);
        assertTrue(small.equals(t));
    }

    @Test
    public void unlockScoreCodeBmpFromGeneratorDecodes() throws Exception {
        String t = decode(readBmp("generator-unlock-qr.bmp"));
        assertNotNull(t);
        assertTrue(t, t.startsWith("SLSPS2."));
    }
}
