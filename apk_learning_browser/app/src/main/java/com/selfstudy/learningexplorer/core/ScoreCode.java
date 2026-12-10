package com.selfstudy.learningexplorer.core;

import org.json.JSONException;
import org.json.JSONObject;

import java.math.BigInteger;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Learning score code from the QR License Generator (shared/license.ts
 * SLSPS2 / SLSPS1, pauCrypto.ts parseScoreCode). A student whose learning score fell
 * below {@link #MIN_TO_STUDY} (0 or less) cannot study until such a code adds points.
 *
 * SLSPS2 (issued now): "SLSPS2." + digits encoding the bytes described in
 * shared/license.ts (QR numeric mode, so the code scans from a screen).
 *
 * SLSPS1 (first form, still accepted): SLSPS1.&lt;b64url payload&gt;.&lt;b64url issuer signature&gt;.&lt;b64url certificate JSON&gt;.&lt;b64url certificate signature&gt;
 * Payload: {v:1, id, b: device ID, u: username or null, pts: 1..1000, i: issued at}.
 * The certificate is the generator's SLSPC1 issuer certificate (its course
 * list does not matter here). Device, student and single use are checked by
 * the caller.
 */
public final class ScoreCode {
    public static final String PREFIX = "SLSPS1";
    public static final int VERSION = 1;
    public static final String PREFIX_COMPACT = "SLSPS2";
    public static final int VERSION_COMPACT = 2;
    public static final int MAX_POINTS = 1000;
    /** Lowest learning score that may still study: at 0 or less studying is locked. */
    public static final int MIN_TO_STUDY = 1;

    private static final String NOT_A_CODE = "This is not a learning score code.";
    private static final String UNTRUSTED = "The score code was not issued by a trusted license generator.";

    public final String id;
    public final String deviceId;
    /** Student username the code is for, null = any student on the device. */
    public final String username;
    public final int points;
    public final String issuedAt;
    public final String issuerName;
    public final String publisherFingerprint;

    private ScoreCode(String id, String deviceId, String username, int points, String issuedAt, String issuerName, String publisherFingerprint) {
        this.id = id;
        this.deviceId = deviceId;
        this.username = username;
        this.points = points;
        this.issuedAt = issuedAt;
        this.issuerName = issuerName;
        this.publisherFingerprint = publisherFingerprint;
    }

    public static ScoreCode parse(String text, List<LicenseToken.TrustedKey> trusted) throws UserException {
        return parse(text, trusted, System.currentTimeMillis());
    }

    public static ScoreCode parse(String text, List<LicenseToken.TrustedKey> trusted, long nowMs) throws UserException {
        String t = text == null ? "" : text.replaceAll("\\s+", "");
        if (t.length() > 6000) throw new UserException(NOT_A_CODE);
        if (t.startsWith(PREFIX_COMPACT + ".")) return parseCompact(t.substring(PREFIX_COMPACT.length() + 1), trusted, nowMs);
        String[] parts = t.split("\\.");
        if (parts.length != 5 || !PREFIX.equals(parts[0])) throw new UserException(NOT_A_CODE);
        byte[] json;
        byte[] sig;
        byte[] certJson;
        byte[] certSig;
        try {
            json = Bytes.fromBase64(parts[1]);
            sig = Bytes.fromBase64(parts[2]);
            certJson = Bytes.fromBase64(parts[3]);
            certSig = Bytes.fromBase64(parts[4]);
        } catch (IllegalArgumentException e) {
            throw new UserException(NOT_A_CODE);
        }
        LicenseToken.IssuerCert cert = LicenseToken.IssuerCert.verify(certJson, certSig, trusted, nowMs, NOT_A_CODE, UNTRUSTED);
        if (!PauPackage.verifySignature(json, sig, cert.key)) throw new UserException("The score code signature is invalid. It was changed or damaged.");
        JSONObject p;
        try {
            p = new JSONObject(Bytes.utf8(json));
        } catch (JSONException e) {
            throw new UserException(NOT_A_CODE);
        }
        if (p.optInt("v") != VERSION || !(p.opt("id") instanceof String) || !(p.opt("b") instanceof String)) throw new UserException("Unsupported learning score code.");
        double pts = p.optDouble("pts", Double.NaN);
        if (Double.isNaN(pts) || Double.isInfinite(pts) || pts < 1 || pts > MAX_POINTS || Math.rint(pts) != pts) throw new UserException("The score code is damaged.");
        String user = p.isNull("u") ? null : p.optString("u", null);
        return new ScoreCode(p.optString("id"), p.optString("b"), user == null || user.isEmpty() ? null : user, (int) pts, p.optString("i"), cert.name, cert.publisherFingerprint);
    }

    /* ---------------- SLSPS2 ---------------- */

    private static final int[] DIGITS_FOR_BYTES = {0, 3, 5, 8, 10, 13, 15};
    private static final String DAMAGED = "The score code is damaged.";

    /** SLSPS2 digits -> bytes: 15 digits per 6 bytes, a last group of k bytes as DIGITS_FOR_BYTES[k] digits; null when invalid. */
    static byte[] digitsToBytes(String digits) {
        for (int i = 0; i < digits.length(); i++) if (digits.charAt(i) < '0' || digits.charAt(i) > '9') return null;
        int full = digits.length() / 15;
        int rest = digits.length() - full * 15;
        int last = -1;
        for (int k = 0; k < 6; k++) if (DIGITS_FOR_BYTES[k] == rest) last = k;
        if (last < 0) return null;
        byte[] out = new byte[full * 6 + last];
        int pos = 0;
        for (int g = 0; g <= full; g++) {
            int k = g < full ? 6 : last;
            if (k == 0) break;
            long n = Long.parseLong(digits.substring(g * 15, g * 15 + DIGITS_FOR_BYTES[k]));
            if (n >= (1L << (8 * k))) return null;
            for (int j = k - 1; j >= 0; j--) {
                out[pos + j] = (byte) (n & 255);
                n >>>= 8;
            }
            pos += k;
        }
        return out;
    }

    /** Bytes -> SLSPS2 digits (tests). */
    static String bytesToDigits(byte[] bytes) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < bytes.length; i += 6) {
            int k = Math.min(6, bytes.length - i);
            long n = 0;
            for (int j = 0; j < k; j++) n = (n << 8) | (bytes[i + j] & 255);
            String s = Long.toString(n);
            for (int z = s.length(); z < DIGITS_FOR_BYTES[k]; z++) sb.append('0');
            sb.append(s);
        }
        return sb.toString();
    }

    /** Raw r||s (64 bytes) -> DER ECDSA signature, as Signature.verify expects. */
    static byte[] rawToDer(byte[] raw, int off) {
        byte[] r = new BigInteger(1, java.util.Arrays.copyOfRange(raw, off, off + 32)).toByteArray();
        byte[] s = new BigInteger(1, java.util.Arrays.copyOfRange(raw, off + 32, off + 64)).toByteArray();
        byte[] out = new byte[6 + r.length + s.length];
        out[0] = 0x30;
        out[1] = (byte) (4 + r.length + s.length);
        out[2] = 0x02;
        out[3] = (byte) r.length;
        System.arraycopy(r, 0, out, 4, r.length);
        out[4 + r.length] = 0x02;
        out[5 + r.length] = (byte) s.length;
        System.arraycopy(s, 0, out, 6 + r.length, s.length);
        return out;
    }

    private static long u48(byte[] b, int off) {
        long n = 0;
        for (int i = 0; i < 6; i++) n = (n << 8) | (b[off + i] & 255);
        return n;
    }

    static String iso(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(ms));
    }

    /** JSON.stringify of a string (JavaScript rules), so the signed certificate JSON is rebuilt byte for byte. */
    static String jsonString(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 2).append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format(Locale.US, "\\u%04x", (int) c));
                    else sb.append(c);
            }
        }
        return sb.append('"').toString();
    }

    private static final class Reader {
        final byte[] b;
        int p;

        Reader(byte[] b, int p) {
            this.b = b;
            this.p = p;
        }

        byte[] take(int n) throws UserException {
            if (n < 0 || p + n > b.length) throw new UserException(DAMAGED);
            byte[] out = java.util.Arrays.copyOfRange(b, p, p + n);
            p += n;
            return out;
        }

        int u8() throws UserException {
            return take(1)[0] & 255;
        }
    }

    private static ScoreCode parseCompact(String digits, List<LicenseToken.TrustedKey> trusted, long nowMs) throws UserException {
        byte[] bytes = digitsToBytes(digits);
        if (bytes == null || bytes.length < 2) throw new UserException(DAMAGED);
        if ((bytes[0] & 255) != VERSION_COMPACT) throw new UserException("Unsupported learning score code.");
        Reader r = new Reader(bytes, 1);
        byte[] body = r.take(r.u8());
        byte[] bodySig = r.take(64);
        int form = r.u8();
        byte[] certJson;
        if (form == 0) {
            int v = r.u8();
            String idHex = Bytes.hex(r.take(16));
            String id = idHex.substring(0, 8) + "-" + idHex.substring(8, 12) + "-" + idHex.substring(12, 16) + "-" + idHex.substring(16, 20) + "-" + idHex.substring(20);
            String iss = Bytes.hex(r.take(32));
            String key;
            try {
                key = Bytes.base64(DeviceKeys.spki(r.take(65)));
            } catch (UserException e) {
                throw new UserException(DAMAGED);
            }
            String name = Bytes.utf8(r.take(r.u8()));
            String nb = iso(u48(r.take(6), 0));
            int hasNa = r.u8();
            if (hasNa > 1) throw new UserException(DAMAGED);
            String na = hasNa == 1 ? iso(u48(r.take(6), 0)) : null;
            certJson = Bytes.utf8("{\"v\":" + v + ",\"id\":" + jsonString(id) + ",\"iss\":" + jsonString(iss) + ",\"key\":" + jsonString(key) + ",\"name\":" + jsonString(name)
                + ",\"nb\":" + jsonString(nb) + ",\"na\":" + (na == null ? "null" : jsonString(na)) + ",\"c\":null}");
        } else if (form == 1) {
            byte[] len = r.take(2);
            certJson = r.take(((len[0] & 255) << 8) | (len[1] & 255));
        } else throw new UserException(DAMAGED);
        byte[] certSig = r.take(64);
        if (r.p != bytes.length) throw new UserException(DAMAGED);
        LicenseToken.IssuerCert cert = LicenseToken.IssuerCert.verify(certJson, rawToDer(certSig, 0), trusted, nowMs, DAMAGED, UNTRUSTED);
        if (!PauPackage.verifySignature(body, rawToDer(bodySig, 0), cert.key)) throw new UserException("The score code signature is invalid. It was changed or damaged.");
        if (body.length < 25 || (body[0] & 255) != VERSION_COMPACT) throw new UserException("Unsupported learning score code.");
        int ulen = body[24] & 255;
        if (body.length != 25 + ulen) throw new UserException(DAMAGED);
        int pts = ((body[16] & 255) << 8) | (body[17] & 255);
        if (pts < 1 || pts > MAX_POINTS) throw new UserException(DAMAGED);
        String user = ulen == 0 ? null : Bytes.utf8(java.util.Arrays.copyOfRange(body, 25, 25 + ulen));
        return new ScoreCode(Bytes.base64url(java.util.Arrays.copyOfRange(body, 1, 10)), "HW-" + Bytes.hex(java.util.Arrays.copyOfRange(body, 10, 16)).toUpperCase(Locale.US), user, pts,
            iso(u48(body, 18)), cert.name, cert.publisherFingerprint);
    }
}
