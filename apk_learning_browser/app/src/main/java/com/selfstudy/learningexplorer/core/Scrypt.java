package com.selfstudy.learningexplorer.core;

import java.security.GeneralSecurityException;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * scrypt (RFC 7914), used for the license-number key derivation
 * (shared/license.ts LICENSE_KDF: N=16384, r=8, p=1, 32 bytes) and for
 * password hashes. Android has no built-in scrypt, so this is a direct Java
 * implementation; it is tested against the RFC vectors and Node's output.
 */
public final class Scrypt {
    private Scrypt() {}

    public static byte[] derive(byte[] password, byte[] salt, int n, int r, int p, int dkLen) {
        if (n < 2 || (n & (n - 1)) != 0) throw new IllegalArgumentException("N must be a power of 2.");
        if ((long) r * p >= 1 << 30 || n > Integer.MAX_VALUE / 128 / r) throw new IllegalArgumentException("scrypt parameters too large.");
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(password.length == 0 ? new byte[1] : password, "HmacSHA256"));
            if (password.length == 0) {
                // HMAC with an empty key equals HMAC with a key of zero bytes padded to the block size.
                mac.init(new SecretKeySpec(new byte[64], "HmacSHA256"));
            }
            byte[] b = pbkdf2(mac, salt, 1, p * 128 * r);
            int[] xy = new int[64 * r];
            int[] v = new int[32 * r * n];
            for (int i = 0; i < p; i++) smix(b, i * 128 * r, r, n, v, xy);
            return pbkdf2(mac, b, 1, dkLen);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] pbkdf2(Mac mac, byte[] salt, int iterations, int dkLen) {
        int hLen = mac.getMacLength();
        byte[] out = new byte[dkLen];
        byte[] block = new byte[salt.length + 4];
        System.arraycopy(salt, 0, block, 0, salt.length);
        int blocks = (dkLen + hLen - 1) / hLen;
        for (int i = 1; i <= blocks; i++) {
            block[salt.length] = (byte) (i >>> 24);
            block[salt.length + 1] = (byte) (i >>> 16);
            block[salt.length + 2] = (byte) (i >>> 8);
            block[salt.length + 3] = (byte) i;
            byte[] u = mac.doFinal(block);
            byte[] t = u.clone();
            for (int c = 1; c < iterations; c++) {
                u = mac.doFinal(u);
                for (int k = 0; k < t.length; k++) t[k] ^= u[k];
            }
            System.arraycopy(t, 0, out, (i - 1) * hLen, Math.min(hLen, dkLen - (i - 1) * hLen));
        }
        return out;
    }

    private static void smix(byte[] b, int off, int r, int n, int[] v, int[] xy) {
        int words = 32 * r;
        int[] x = new int[words];
        for (int k = 0; k < words; k++) {
            int i = off + k * 4;
            x[k] = (b[i] & 255) | (b[i + 1] & 255) << 8 | (b[i + 2] & 255) << 16 | (b[i + 3] & 255) << 24;
        }
        for (int i = 0; i < n; i++) {
            System.arraycopy(x, 0, v, i * words, words);
            blockMix(x, r, xy);
        }
        for (int i = 0; i < n; i++) {
            int j = x[(2 * r - 1) * 16] & (n - 1);
            int base = j * words;
            for (int k = 0; k < words; k++) x[k] ^= v[base + k];
            blockMix(x, r, xy);
        }
        for (int k = 0; k < words; k++) {
            int i = off + k * 4;
            b[i] = (byte) x[k];
            b[i + 1] = (byte) (x[k] >>> 8);
            b[i + 2] = (byte) (x[k] >>> 16);
            b[i + 3] = (byte) (x[k] >>> 24);
        }
    }

    private static void blockMix(int[] b, int r, int[] y) {
        int[] x = new int[16];
        System.arraycopy(b, (2 * r - 1) * 16, x, 0, 16);
        for (int i = 0; i < 2 * r; i++) {
            for (int k = 0; k < 16; k++) x[k] ^= b[i * 16 + k];
            salsa8(x);
            System.arraycopy(x, 0, y, i * 16, 16);
        }
        for (int i = 0; i < r; i++) System.arraycopy(y, (i * 2) * 16, b, i * 16, 16);
        for (int i = 0; i < r; i++) System.arraycopy(y, (i * 2 + 1) * 16, b, (i + r) * 16, 16);
    }

    private static int rotl(int a, int b) {
        return (a << b) | (a >>> (32 - b));
    }

    private static void salsa8(int[] b) {
        int x0 = b[0], x1 = b[1], x2 = b[2], x3 = b[3], x4 = b[4], x5 = b[5], x6 = b[6], x7 = b[7];
        int x8 = b[8], x9 = b[9], x10 = b[10], x11 = b[11], x12 = b[12], x13 = b[13], x14 = b[14], x15 = b[15];
        for (int i = 0; i < 8; i += 2) {
            x4 ^= rotl(x0 + x12, 7); x8 ^= rotl(x4 + x0, 9); x12 ^= rotl(x8 + x4, 13); x0 ^= rotl(x12 + x8, 18);
            x9 ^= rotl(x5 + x1, 7); x13 ^= rotl(x9 + x5, 9); x1 ^= rotl(x13 + x9, 13); x5 ^= rotl(x1 + x13, 18);
            x14 ^= rotl(x10 + x6, 7); x2 ^= rotl(x14 + x10, 9); x6 ^= rotl(x2 + x14, 13); x10 ^= rotl(x6 + x2, 18);
            x3 ^= rotl(x15 + x11, 7); x7 ^= rotl(x3 + x15, 9); x11 ^= rotl(x7 + x3, 13); x15 ^= rotl(x11 + x7, 18);
            x1 ^= rotl(x0 + x3, 7); x2 ^= rotl(x1 + x0, 9); x3 ^= rotl(x2 + x1, 13); x0 ^= rotl(x3 + x2, 18);
            x6 ^= rotl(x5 + x4, 7); x7 ^= rotl(x6 + x5, 9); x4 ^= rotl(x7 + x6, 13); x5 ^= rotl(x4 + x7, 18);
            x11 ^= rotl(x10 + x9, 7); x8 ^= rotl(x11 + x10, 9); x9 ^= rotl(x8 + x11, 13); x10 ^= rotl(x9 + x8, 18);
            x12 ^= rotl(x15 + x14, 7); x13 ^= rotl(x12 + x15, 9); x14 ^= rotl(x13 + x12, 13); x15 ^= rotl(x14 + x13, 18);
        }
        b[0] += x0; b[1] += x1; b[2] += x2; b[3] += x3; b[4] += x4; b[5] += x5; b[6] += x6; b[7] += x7;
        b[8] += x8; b[9] += x9; b[10] += x10; b[11] += x11; b[12] += x12; b[13] += x13; b[14] += x14; b[15] += x15;
    }
}
