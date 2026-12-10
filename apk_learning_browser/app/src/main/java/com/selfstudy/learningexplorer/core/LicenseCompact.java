package com.selfstudy.learningexplorer.core;

import java.util.Arrays;
import java.util.Locale;

/**
 * SLSP3: the compact QR form of an SLSP1 / SLSP2 license token
 * (problem_editor/shared/license.ts). "SLSP3." + digits (SLSPS2 digit groups)
 * of [3, kind (1 = SLSP1, 2 = SLSP2), payload, raw signature (64), and for
 * SLSP2 the certificate and its raw signature]. Payload and certificate are
 * tagged JSON that is rebuilt byte for byte, so the signatures still verify.
 * Only expansion is needed here: Learning Explorer reads these QR codes.
 */
public final class LicenseCompact {
    public static final String PREFIX = "SLSP3";
    public static final int FORMAT = 3;
    public static final String DAMAGED = "The license QR code is damaged. Scan it again or ask for a new one.";
    private static final String[] KEYS = {"v", "lid", "c", "p", "k", "t", "b", "e", "i", "w", "x", "d", "id", "iss", "key", "name", "nb", "na"};

    private LicenseCompact() {}

    /** SLSP3 text -> SLSP1 / SLSP2 text; any other text is only trimmed. */
    public static String expand(String text) throws UserException {
        String t = text == null ? "" : text.trim();
        String head = PREFIX + ".";
        if (!t.startsWith(head)) return t;
        byte[] bytes = ScoreCode.digitsToBytes(t.substring(head.length()).replaceAll("\\s+", ""));
        if (bytes == null || bytes.length < 2) throw new UserException(DAMAGED);
        int kind = bytes[1] & 255;
        if ((bytes[0] & 255) != FORMAT || (kind != 1 && kind != 2)) throw new UserException("Unsupported license version.");
        try {
            Reader r = new Reader(bytes, 2);
            byte[] json = object(r);
            byte[] sig = ScoreCode.rawToDer(r.take(64), 0);
            if (kind == 1) {
                if (!r.done()) throw new IllegalStateException("extra");
                return LicenseToken.PREFIX + "." + Bytes.base64url(json) + "." + Bytes.base64url(sig);
            }
            byte[] cert = object(r);
            byte[] certSig = ScoreCode.rawToDer(r.take(64), 0);
            if (!r.done()) throw new IllegalStateException("extra");
            return LicenseToken.PREFIX_DELEGATED + "." + Bytes.base64url(json) + "." + Bytes.base64url(sig) + "." + Bytes.base64url(cert) + "." + Bytes.base64url(certSig);
        } catch (RuntimeException | UserException e) {
            throw new UserException(DAMAGED);
        }
    }

    private static byte[] object(Reader r) throws UserException {
        int n = r.u8();
        StringBuilder sb = new StringBuilder("{");
        for (int i = 0; i < n; i++) {
            int ki = r.u8();
            String key;
            if (ki == 255) key = Bytes.utf8(r.take(r.u8()));
            else if (ki < KEYS.length) key = KEYS[ki];
            else throw new IllegalStateException("key");
            if (i > 0) sb.append(',');
            sb.append(ScoreCode.jsonString(key)).append(':');
            value(r, sb);
        }
        return Bytes.utf8(sb.append('}').toString());
    }

    private static void value(Reader r, StringBuilder sb) throws UserException {
        int tag = r.u8();
        switch (tag) {
            case 0: sb.append("null"); return;
            case 1: sb.append(r.u8()); return;
            case 2: {
                String h = Bytes.hex(r.take(16));
                sb.append(ScoreCode.jsonString(h.substring(0, 8) + "-" + h.substring(8, 12) + "-" + h.substring(12, 16) + "-" + h.substring(16, 20) + "-" + h.substring(20)));
                return;
            }
            case 3: {
                byte[] b = r.take(6);
                long ms = 0;
                for (int i = 0; i < 6; i++) ms = (ms << 8) | (b[i] & 255);
                sb.append(ScoreCode.jsonString(ScoreCode.iso(ms)));
                return;
            }
            case 4: sb.append(ScoreCode.jsonString("HW-" + Bytes.hex(r.take(6)).toUpperCase(Locale.US))); return;
            case 5: sb.append(ScoreCode.jsonString(Bytes.hex(r.take(r.u8())))); return;
            case 6: sb.append(ScoreCode.jsonString(Bytes.base64url(r.take(r.u8())))); return;
            case 7: sb.append(ScoreCode.jsonString(Bytes.base64(r.take(r.u8())))); return;
            case 8: sb.append(ScoreCode.jsonString(Bytes.base64(DeviceKeys.spki(r.take(65))))); return;
            case 9: sb.append(ScoreCode.jsonString(Bytes.utf8(r.take(r.u16())))); return;
            case 10: {
                int n = r.u8();
                sb.append('[');
                for (int i = 0; i < n; i++) {
                    if (i > 0) sb.append(',');
                    value(r, sb);
                }
                sb.append(']');
                return;
            }
            default: throw new IllegalStateException("tag");
        }
    }

    private static final class Reader {
        final byte[] b;
        int p;

        Reader(byte[] b, int p) {
            this.b = b;
            this.p = p;
        }

        byte[] take(int n) {
            if (n < 0 || p + n > b.length) throw new IllegalStateException("short");
            byte[] out = Arrays.copyOfRange(b, p, p + n);
            p += n;
            return out;
        }

        int u8() {
            return take(1)[0] & 255;
        }

        int u16() {
            byte[] x = take(2);
            return ((x[0] & 255) << 8) | (x[1] & 255);
        }

        boolean done() {
            return p == b.length;
        }
    }
}
