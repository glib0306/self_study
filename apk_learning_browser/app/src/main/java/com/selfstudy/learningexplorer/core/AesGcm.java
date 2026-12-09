package com.selfstudy.learningexplorer.core;

import java.security.GeneralSecurityException;

import javax.crypto.Cipher;
import javax.crypto.spec.SecretKeySpec;

/**
 * AES-256-GCM in the .pau layout: iv (12 bytes) || ciphertext || tag (16 bytes)
 * with additional authenticated data (shared/pau.ts).
 *
 * Android 4.4 (API 19) and later use the platform cipher. Android 4.1-4.3 have
 * no Cipher.updateAAD and no GCMParameterSpec, so this class carries a small
 * GCM implementation (NIST SP 800-38D) on top of AES/ECB for those versions;
 * the unit tests check both paths against data encrypted by Node.
 */
public final class AesGcm {
    public static final int IV_BYTES = 12;
    public static final int TAG_BYTES = 16;

    /** Set by the app at start-up: true on API 19+. Tests exercise both values. */
    public static volatile boolean usePlatform = true;

    private AesGcm() {}

    public static class AuthException extends Exception {
        public AuthException() {
            super("Decryption failed: the data was modified or the key is wrong.");
        }
    }

    public static byte[] decrypt(byte[] data, byte[] key, byte[] aad) throws AuthException {
        if (data.length < IV_BYTES + TAG_BYTES) throw new AuthException();
        if (key.length != 32 && key.length != 16) throw new AuthException();
        return usePlatform ? platformDecrypt(data, key, aad) : softDecrypt(data, key, aad);
    }

    public static byte[] encrypt(byte[] plain, byte[] key, byte[] aad) {
        byte[] iv = Bytes.random(IV_BYTES);
        return usePlatform ? platformEncrypt(plain, key, aad, iv) : softEncrypt(plain, key, aad, iv);
    }

    /* ---------------- platform (API 19+) ---------------- */

    private static byte[] platformDecrypt(byte[] data, byte[] key, byte[] aad) throws AuthException {
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new javax.crypto.spec.GCMParameterSpec(TAG_BYTES * 8, data, 0, IV_BYTES));
            c.updateAAD(aad);
            return c.doFinal(data, IV_BYTES, data.length - IV_BYTES);
        } catch (GeneralSecurityException e) {
            throw new AuthException();
        }
    }

    private static byte[] platformEncrypt(byte[] plain, byte[] key, byte[] aad, byte[] iv) {
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new javax.crypto.spec.GCMParameterSpec(TAG_BYTES * 8, iv));
            c.updateAAD(aad);
            return Bytes.concat(iv, c.doFinal(plain));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /* ---------------- software GCM (API 16-18) ---------------- */

    private static byte[] softDecrypt(byte[] data, byte[] key, byte[] aad) throws AuthException {
        try {
            Soft g = new Soft(key);
            int n = data.length - IV_BYTES - TAG_BYTES;
            byte[] j0 = g.j0(data);
            byte[] tag = g.tag(j0, aad, data, IV_BYTES, n);
            byte[] given = new byte[TAG_BYTES];
            System.arraycopy(data, data.length - TAG_BYTES, given, 0, TAG_BYTES);
            if (!Bytes.equal(tag, given)) throw new AuthException();
            byte[] out = new byte[n];
            g.ctr(j0, data, IV_BYTES, n, out, 0);
            return out;
        } catch (GeneralSecurityException e) {
            throw new AuthException();
        }
    }

    private static byte[] softEncrypt(byte[] plain, byte[] key, byte[] aad, byte[] iv) {
        try {
            Soft g = new Soft(key);
            byte[] out = new byte[IV_BYTES + plain.length + TAG_BYTES];
            System.arraycopy(iv, 0, out, 0, IV_BYTES);
            byte[] j0 = g.j0(out);
            g.ctr(j0, plain, 0, plain.length, out, IV_BYTES);
            byte[] tag = g.tag(j0, aad, out, IV_BYTES, plain.length);
            System.arraycopy(tag, 0, out, IV_BYTES + plain.length, TAG_BYTES);
            return out;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** GCM with a 96-bit IV: CTR keystream from AES/ECB, GHASH with a 4-bit table (Shoup). */
    private static final class Soft {
        private final Cipher ecb;
        private final long[] tableHi = new long[16];
        private final long[] tableLo = new long[16];

        Soft(byte[] key) throws GeneralSecurityException {
            ecb = Cipher.getInstance("AES/ECB/NoPadding");
            ecb.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"));
            byte[] h = ecb.doFinal(new byte[16]);
            long hh = load(h, 0);
            long hl = load(h, 8);
            // table[i] = i * H in GF(2^128), for the 4-bit index i (bit order as in GCM).
            tableHi[8] = hh;
            tableLo[8] = hl;
            for (int i = 4; i > 0; i >>= 1) {
                long lo = tableLo[i * 2];
                long hi = tableHi[i * 2];
                boolean carry = (lo & 1) != 0;
                lo = (lo >>> 1) | (hi << 63);
                hi = hi >>> 1;
                if (carry) hi ^= 0xe100000000000000L;
                tableHi[i] = hi;
                tableLo[i] = lo;
            }
            for (int i = 2; i < 16; i <<= 1)
                for (int j = 1; j < i; j++) {
                    tableHi[i + j] = tableHi[i] ^ tableHi[j];
                    tableLo[i + j] = tableLo[i] ^ tableLo[j];
                }
        }

        private static final long[] R = {
            0x0000L, 0x1c20L, 0x3840L, 0x2460L, 0x7080L, 0x6ca0L, 0x48c0L, 0x54e0L,
            0xe100L, 0xfd20L, 0xd940L, 0xc560L, 0x9180L, 0x8da0L, 0xa9c0L, 0xb5e0L
        };

        private static long load(byte[] b, int o) {
            long v = 0;
            for (int i = 0; i < 8; i++) v = (v << 8) | (b[o + i] & 255);
            return v;
        }

        private static void store(long v, byte[] b, int o) {
            for (int i = 7; i >= 0; i--) {
                b[o + i] = (byte) v;
                v >>>= 8;
            }
        }

        /** y = (y xor block) * H */
        private void mult(long[] y) {
            long zh = 0;
            long zl = 0;
            byte[] x = new byte[16];
            store(y[0], x, 0);
            store(y[1], x, 8);
            for (int i = 15; i >= 0; i--) {
                int lo = x[i] & 15;
                int hi = (x[i] >> 4) & 15;
                for (int half = 0; half < 2; half++) {
                    int nib = half == 0 ? lo : hi;
                    if (i != 15 || half != 0) {
                        int rem = (int) (zl & 15);
                        zl = (zl >>> 4) | (zh << 60);
                        zh = (zh >>> 4) ^ (R[rem] << 48);
                    }
                    zh ^= tableHi[nib];
                    zl ^= tableLo[nib];
                }
            }
            y[0] = zh;
            y[1] = zl;
        }

        private void ghashBlocks(long[] y, byte[] data, int off, int len) {
            byte[] block = new byte[16];
            for (int i = 0; i < len; i += 16) {
                int n = Math.min(16, len - i);
                java.util.Arrays.fill(block, (byte) 0);
                System.arraycopy(data, off + i, block, 0, n);
                y[0] ^= load(block, 0);
                y[1] ^= load(block, 8);
                mult(y);
            }
        }

        byte[] j0(byte[] ivSource) {
            byte[] j0 = new byte[16];
            System.arraycopy(ivSource, 0, j0, 0, IV_BYTES);
            j0[15] = 1;
            return j0;
        }

        /** CTR starting at inc32(J0); keystream blocks are produced in batches for speed. */
        void ctr(byte[] j0, byte[] in, int inOff, int len, byte[] out, int outOff) throws GeneralSecurityException {
            int counter = ((j0[12] & 255) << 24) | ((j0[13] & 255) << 16) | ((j0[14] & 255) << 8) | (j0[15] & 255);
            final int batch = 4096;
            byte[] ctrBlocks = new byte[batch * 16];
            for (int done = 0; done < len; done += batch * 16) {
                int blocks = Math.min(batch, (len - done + 15) / 16);
                for (int b = 0; b < blocks; b++) {
                    counter++;
                    int o = b * 16;
                    System.arraycopy(j0, 0, ctrBlocks, o, 12);
                    ctrBlocks[o + 12] = (byte) (counter >>> 24);
                    ctrBlocks[o + 13] = (byte) (counter >>> 16);
                    ctrBlocks[o + 14] = (byte) (counter >>> 8);
                    ctrBlocks[o + 15] = (byte) counter;
                }
                byte[] ks = ecb.doFinal(ctrBlocks, 0, blocks * 16);
                int n = Math.min(blocks * 16, len - done);
                for (int i = 0; i < n; i++) out[outOff + done + i] = (byte) (in[inOff + done + i] ^ ks[i]);
            }
        }

        byte[] tag(byte[] j0, byte[] aad, byte[] cipher, int off, int len) throws GeneralSecurityException {
            long[] y = new long[2];
            ghashBlocks(y, aad, 0, aad.length);
            ghashBlocks(y, cipher, off, len);
            y[0] ^= (long) aad.length * 8;
            y[1] ^= (long) len * 8;
            mult(y);
            byte[] s = new byte[16];
            store(y[0], s, 0);
            store(y[1], s, 8);
            byte[] ek = ecb.doFinal(j0);
            for (int i = 0; i < 16; i++) s[i] ^= ek[i];
            return s;
        }
    }
}
