package com.selfstudy.learningexplorer.core;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Arrays;

/**
 * Byte helpers shared by the package, license and storage code. Pure Java
 * (no android.* classes) so the core can be unit-tested on the JVM; Base64 is
 * implemented here because java.util.Base64 needs Android 8.0.
 */
public final class Bytes {
    public static final Charset UTF8 = Charset.forName("UTF-8");
    private static final char[] HEX = "0123456789abcdef".toCharArray();
    private static final String B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    private static final SecureRandom RANDOM = new SecureRandom();

    private Bytes() {}

    public static byte[] utf8(String s) {
        return s.getBytes(UTF8);
    }

    public static String utf8(byte[] b) {
        return new String(b, UTF8);
    }

    public static String hex(byte[] data) {
        char[] out = new char[data.length * 2];
        for (int i = 0; i < data.length; i++) {
            out[i * 2] = HEX[(data[i] >> 4) & 15];
            out[i * 2 + 1] = HEX[data[i] & 15];
        }
        return new String(out);
    }

    public static byte[] sha256(byte[] data) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(data);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    public static String sha256Hex(byte[] data) {
        return hex(sha256(data));
    }

    public static byte[] random(int n) {
        byte[] b = new byte[n];
        RANDOM.nextBytes(b);
        return b;
    }

    /** Constant-time comparison. */
    public static boolean equal(byte[] a, byte[] b) {
        return MessageDigest.isEqual(a, b);
    }

    public static void wipe(byte[] b) {
        if (b != null) Arrays.fill(b, (byte) 0);
    }

    public static byte[] concat(byte[]... parts) {
        int n = 0;
        for (byte[] p : parts) n += p.length;
        byte[] out = new byte[n];
        int o = 0;
        for (byte[] p : parts) {
            System.arraycopy(p, 0, out, o, p.length);
            o += p.length;
        }
        return out;
    }

    /** Reads a whole stream, refusing more than {@code max} bytes. */
    public static byte[] readAll(InputStream in, long max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        long total = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > max) throw new IOException("Data too large.");
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    /* ---------------- Base64 (standard and URL-safe, padding optional on input) ---------------- */

    public static String base64(byte[] data) {
        return encode(data, false);
    }

    public static String base64url(byte[] data) {
        return encode(data, true);
    }

    private static String encode(byte[] data, boolean url) {
        StringBuilder sb = new StringBuilder((data.length + 2) / 3 * 4);
        for (int i = 0; i < data.length; i += 3) {
            int b0 = data[i] & 255;
            int b1 = i + 1 < data.length ? data[i + 1] & 255 : 0;
            int b2 = i + 2 < data.length ? data[i + 2] & 255 : 0;
            int v = (b0 << 16) | (b1 << 8) | b2;
            sb.append(ch(v >> 18, url)).append(ch(v >> 12, url));
            if (i + 1 < data.length) sb.append(ch(v >> 6, url));
            else if (!url) sb.append('=');
            if (i + 2 < data.length) sb.append(ch(v, url));
            else if (!url) sb.append('=');
        }
        return sb.toString();
    }

    private static char ch(int v, boolean url) {
        char c = B64.charAt(v & 63);
        if (url && c == '+') return '-';
        if (url && c == '/') return '_';
        return c;
    }

    /** Decodes standard or URL-safe Base64; whitespace and padding are ignored. */
    public static byte[] fromBase64(String s) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(s.length() * 3 / 4);
        int acc = 0;
        int bits = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            int v;
            if (c >= 'A' && c <= 'Z') v = c - 'A';
            else if (c >= 'a' && c <= 'z') v = c - 'a' + 26;
            else if (c >= '0' && c <= '9') v = c - '0' + 52;
            else if (c == '+' || c == '-') v = 62;
            else if (c == '/' || c == '_') v = 63;
            else if (c == '=' || c == ' ' || c == '\n' || c == '\r' || c == '\t') continue;
            else throw new IllegalArgumentException("Invalid Base64 text.");
            acc = (acc << 6) | v;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((acc >> bits) & 255);
            }
        }
        return out.toByteArray();
    }
}
