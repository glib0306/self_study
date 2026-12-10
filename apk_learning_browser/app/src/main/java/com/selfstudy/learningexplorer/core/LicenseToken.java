package com.selfstudy.learningexplorer.core;

import org.json.JSONException;
import org.json.JSONObject;

import java.text.ParsePosition;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Pattern;

/**
 * Offline QR course license (problem_editor/shared/license.ts).
 *
 * QR text: SLSP1.&lt;base64url(payload JSON)&gt;.&lt;base64url(ECDSA P-256 SHA-256 signature)&gt;
 * The content key inside is wrapped with AES-256-GCM under
 * scrypt(secret, "slsp-license/1|lid|bindId", N=16384, r=8, p=1, 32), where the
 * secret is
 *  - payload version 2 (QR-only, the default): the fixed {@link #QR_ONLY_WRAP_SECRET},
 *    so the QR code alone activates the license;
 *  - payload version 1 (older licenses): the license number given separately.
 * Payload version 3 (device-bound licenses issued from a signed purchase
 * request) wraps the key for this installation's device encryption key
 * instead (ECDH P-256 + HKDF-SHA256, {@link DeviceKeys}); fields x (issuer's
 * ephemeral point) and d (device key fingerprint).
 */
public final class LicenseToken {
    public static final String PREFIX = "SLSP1";
    /** Issued by a QR License Number Generator with a publisher-signed issuer certificate. */
    public static final String PREFIX_DELEGATED = "SLSP2";
    private static final long CERT_CLOCK_SKEW_MS = 10L * 60 * 1000;
    public static final Pattern MACHINE_ID = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9-]{3,63}$");
    public static final int KDF_N = 16384;
    public static final int KDF_R = 8;
    public static final int KDF_P = 1;
    public static final int VERSION_NUMBER = 1;
    public static final int VERSION_QR_ONLY = 2;
    /** Content key encrypted to the requesting installation's device encryption key. */
    public static final int VERSION_DEVICE_KEY = 3;
    public static final String OTHER_INSTALLATION = "This license was issued for another installation of Learning Explorer (for example before it was reinstalled). Send a new purchase request from this device.";
    /** scrypt secret of version 2 payloads (already in normalised form). */
    public static final String QR_ONLY_WRAP_SECRET = "SLSP-QR-ONLY-V2";

    /** Payload version: 1 (needs the license number), 2 (QR-only) or 3 (device key). */
    public final int version;

    /** The exact token text. */
    public final String text;
    public final String licenseId;
    public final String courseId;
    public final String packageId;
    public final String keyId;
    /** "m" machine-bound or "f" floating. */
    public final String type;
    public final String bindId;
    public final String expiresAt;
    public final String issuedAt;
    public final byte[] wrapped;
    /** Version 3 only: the issuer's ephemeral P-256 point and the device key fingerprint (else null). */
    public final byte[] ephemeral;
    public final String deviceKeyFingerprint;
    /** Fingerprint of the publisher key that verified the signature (or certified the issuer). */
    public final String publisherFingerprint;
    /** Name of the license generator for SLSP2 tokens, null for SLSP1. */
    public String issuerName;

    private LicenseToken(String text, JSONObject p, String fingerprint) throws JSONException {
        this.text = text;
        version = p.getInt("v");
        licenseId = p.getString("lid");
        courseId = p.getString("c");
        packageId = p.getString("p");
        keyId = p.getString("k");
        type = p.getString("t");
        bindId = p.isNull("b") ? null : p.getString("b");
        expiresAt = p.isNull("e") ? null : p.getString("e");
        issuedAt = p.getString("i");
        wrapped = Bytes.fromBase64(p.getString("w"));
        ephemeral = p.isNull("x") ? null : Bytes.fromBase64(p.getString("x"));
        deviceKeyFingerprint = p.isNull("d") ? null : p.getString("d");
        publisherFingerprint = fingerprint;
    }

    public static final class TrustedKey {
        public final String fingerprint;
        public final byte[] der;

        public TrustedKey(String fingerprint, byte[] der) {
            this.fingerprint = fingerprint;
            this.der = der;
        }
    }

    /** Uppercase, no whitespace (normalizeLicenseNumber). */
    public static String normalizeNumber(String value) {
        return value.replaceAll("\\s+", "").toUpperCase(Locale.ROOT);
    }

    /**
     * Parses a token and verifies it: SLSP1 must be signed by a trusted
     * publisher key; SLSP2 must carry an issuer certificate signed by a
     * trusted publisher, valid now and covering the course, and be signed by
     * the certified issuer key (problem_editor/shared/license.ts).
     */
    public static LicenseToken parse(String text, List<TrustedKey> trusted) throws UserException {
        return parse(text, trusted, System.currentTimeMillis());
    }

    public static LicenseToken parse(String text, List<TrustedKey> trusted, long nowMs) throws UserException {
        // A compact SLSP3 QR expands to its classic signed text, which is what is verified and stored.
        String t = text != null && text.length() > 8000 ? text : LicenseCompact.expand(text);
        String[] parts = t.split("\\.");
        boolean delegated = parts.length == 5 && PREFIX_DELEGATED.equals(parts[0]);
        if (t.length() > 8000 || !(delegated || (parts.length == 3 && PREFIX.equals(parts[0])))) throw new UserException("This is not a course license QR code.");
        if (trusted.isEmpty()) throw new UserException("No trusted course publisher yet. Import the course package and confirm its publisher first.");
        byte[] json;
        byte[] sig;
        try {
            json = Bytes.fromBase64(parts[1]);
            sig = Bytes.fromBase64(parts[2]);
        } catch (IllegalArgumentException e) {
            throw new UserException("This is not a course license QR code.");
        }
        if (delegated) return parseDelegated(t, json, sig, parts, trusted, nowMs);
        for (TrustedKey k : trusted) {
            if (!PauPackage.verifySignature(json, sig, k.der)) continue;
            return payload(t, json, k.fingerprint);
        }
        throw new UserException(UNTRUSTED);
    }

    private static LicenseToken payload(String t, byte[] json, String fingerprint) throws UserException {
        try {
            JSONObject p = new JSONObject(Bytes.utf8(json));
            int v = p.getInt("v");
            if (v != VERSION_NUMBER && v != VERSION_QR_ONLY && v != VERSION_DEVICE_KEY) throw new UserException("Unsupported license version.");
            return new LicenseToken(t, p, fingerprint);
        } catch (JSONException | IllegalArgumentException e) {
            throw new UserException("The license content is damaged.");
        }
    }

    private static final String UNTRUSTED = "The license signature is invalid or it was issued by an untrusted publisher.";

    private static LicenseToken parseDelegated(String t, byte[] json, byte[] sig, String[] parts, List<TrustedKey> trusted, long nowMs) throws UserException {
        byte[] certJson;
        byte[] certSig;
        try {
            certJson = Bytes.fromBase64(parts[3]);
            certSig = Bytes.fromBase64(parts[4]);
        } catch (IllegalArgumentException e) {
            throw new UserException("This is not a course license QR code.");
        }
        IssuerCert cert = IssuerCert.verify(certJson, certSig, trusted, nowMs, "This is not a course license QR code.", UNTRUSTED);
        if (!PauPackage.verifySignature(json, sig, cert.key)) throw new UserException(UNTRUSTED);
        LicenseToken token = payload(t, json, cert.publisherFingerprint);
        if (!cert.covers(token.courseId)) throw new UserException("The license generator is not authorised to license this course.");
        token.issuerName = cert.name;
        return token;
    }

    /**
     * A verified SLSPC1 issuer certificate of a QR License Number Generator
     * (problem_editor/shared/license.ts): signed by a trusted publisher whose
     * fingerprint is {@code iss}, version 1, valid now within the clock skew.
     * Used for SLSP2 licenses and for signed license status files.
     */
    public static final class IssuerCert {
        public static final String PREFIX = "SLSPC1";
        /** SPKI DER of the generator's issuer key. */
        public final byte[] key;
        public final String publisherFingerprint;
        public final String name;
        /** Course ids the generator may license; null = all courses of the publisher. */
        public final List<String> courses;

        private IssuerCert(byte[] key, String publisherFingerprint, String name, List<String> courses) {
            this.key = key;
            this.publisherFingerprint = publisherFingerprint;
            this.name = name;
            this.courses = courses;
        }

        public boolean covers(String courseId) {
            return courses == null || courses.contains(courseId);
        }

        /** Verifies "SLSPC1.&lt;base64url(JSON)&gt;.&lt;base64url(signature)&gt;". */
        public static IssuerCert parse(String text, List<TrustedKey> trusted, long nowMs, String malformed, String untrusted) throws UserException {
            String[] parts = text == null ? new String[0] : text.trim().split("\\.");
            if (parts.length != 3 || !PREFIX.equals(parts[0])) throw new UserException(malformed);
            try {
                return verify(Bytes.fromBase64(parts[1]), Bytes.fromBase64(parts[2]), trusted, nowMs, malformed, untrusted);
            } catch (IllegalArgumentException e) {
                throw new UserException(malformed);
            }
        }

        static IssuerCert verify(byte[] certJson, byte[] certSig, List<TrustedKey> trusted, long nowMs, String malformed, String untrusted) throws UserException {
            JSONObject cert;
            try {
                cert = new JSONObject(Bytes.utf8(certJson));
            } catch (JSONException e) {
                throw new UserException(malformed);
            }
            String iss = cert.optString("iss");
            TrustedKey publisher = null;
            for (TrustedKey k : trusted) if (k.fingerprint.equals(iss)) publisher = k;
            if (publisher == null || !PauPackage.verifySignature(certJson, certSig, publisher.der)) throw new UserException(untrusted);
            if (cert.optInt("v") != 1 || cert.optString("key").isEmpty()) throw new UserException("Unsupported license generator certificate.");
            Date nb = parseIso(cert.optString("nb"));
            if (nb == null || nb.getTime() - CERT_CLOCK_SKEW_MS > nowMs) throw new UserException("The license generator certificate is not valid yet.");
            if (!cert.isNull("na")) {
                Date na = parseIso(cert.optString("na"));
                if (na == null || na.getTime() + CERT_CLOCK_SKEW_MS < nowMs) throw new UserException("The license generator certificate has expired.");
            }
            byte[] key;
            try {
                key = Bytes.fromBase64(cert.optString("key"));
            } catch (IllegalArgumentException e) {
                throw new UserException("Unsupported license generator certificate.");
            }
            List<String> courses = null;
            org.json.JSONArray c = cert.optJSONArray("c");
            if (c != null && !cert.isNull("c")) {
                courses = new java.util.ArrayList<>();
                for (int i = 0; i < c.length(); i++) courses.add(c.optString(i));
            }
            return new IssuerCert(key, iss, cert.optString("name", null), courses);
        }
    }

    /** States a license can be in (shared/browser.ts LicenseState). */
    public static final String ACTIVE = "active";
    public static final String EXPIRED = "expired";
    public static final String INVALID = "invalid";

    public static final class Problem {
        public final String state;
        public final String reason;

        public Problem(String state, String reason) {
            this.state = state;
            this.reason = reason;
        }
    }

    /**
     * Checks this license against the installed package and this device; the
     * same rules and messages as the Windows Learning Browser. Returns null
     * when the license is valid.
     */
    public Problem problem(PackageInfo pkg, String machineId, long nowMs, boolean clockRolledBack) {
        return problem(pkg, machineId, null, nowMs, clockRolledBack);
    }

    /**
     * As {@link #problem(PackageInfo, String, long, boolean)}, with the
     * fingerprint of this installation's device encryption key (null when the
     * device has no keys yet): a version 3 license must name it.
     */
    public Problem problem(PackageInfo pkg, String machineId, String deviceFingerprint, long nowMs, boolean clockRolledBack) {
        if (pkg == null) return new Problem(INVALID, "The course package is not installed.");
        if (!courseId.equals(pkg.courseId)) return new Problem(INVALID, "The license is for a different course.");
        // From the package publisher, or from a generator whose course list (.pcs) names this installed package.
        if (pkg.publisherFingerprint != null && !pkg.publisherFingerprint.equals(publisherFingerprint) && !publisherFingerprint.equals(pkg.catalogIssuerFingerprint))
            return new Problem(INVALID, "The license was issued by a different publisher than the course package.");
        if (!packageId.equals(pkg.packageId) || !keyId.equals(pkg.keyId))
            return new Problem(INVALID, "The license is for another version of this course. Import the matching package or request a new license.");
        if (!"m".equals(type) && !"f".equals(type)) return new Problem(INVALID, "Unknown license type.");
        if ("m".equals(type)) {
            if (bindId == null || bindId.isEmpty())
                return new Problem(INVALID, "This license is not bound to a device yet. Send your device ID (" + machineId + ") to the administrator to receive a bound license.");
            if (!bindId.equalsIgnoreCase(machineId))
                return new Problem(INVALID, "This license is registered to another device (" + bindId + "). This device is " + machineId + ".");
        }
        if (version == VERSION_DEVICE_KEY && (deviceFingerprint == null || !deviceFingerprint.equals(deviceKeyFingerprint))) return new Problem(INVALID, OTHER_INSTALLATION);
        if (expiresAt != null) {
            Date exp = parseIso(expiresAt);
            if (exp == null) return new Problem(INVALID, "The license expiry date is invalid.");
            if (clockRolledBack) return new Problem(INVALID, "The system clock appears to have been set back. Correct the date and time to use time-limited licenses.");
            if (exp.getTime() < nowMs) return new Problem(EXPIRED, "The license expired on " + expiresAt.substring(0, Math.min(10, expiresAt.length())) + ".");
        }
        return null;
    }

    /** Package facts the license is checked against. */
    public static final class PackageInfo {
        public final String courseId;
        public final String packageId;
        public final String keyId;
        public final String publisherFingerprint;
        /** The generator whose trusted course list names this exact package, or null. */
        public final String catalogIssuerFingerprint;

        public PackageInfo(String courseId, String packageId, String keyId, String publisherFingerprint) {
            this(courseId, packageId, keyId, publisherFingerprint, null);
        }

        public PackageInfo(String courseId, String packageId, String keyId, String publisherFingerprint, String catalogIssuerFingerprint) {
            this.courseId = courseId;
            this.packageId = packageId;
            this.keyId = keyId;
            this.publisherFingerprint = publisherFingerprint;
            this.catalogIssuerFingerprint = catalogIssuerFingerprint;
        }

        public static PackageInfo of(PauPackage p) {
            return new PackageInfo(p.courseId, p.packageId, p.keyId, p.publisherFingerprint);
        }
    }

    /** True when activating needs the separately given license number (version 1). */
    public boolean needsNumber() {
        return version == VERSION_NUMBER;
    }

    /** True for a version 3 license, which needs this installation's device keys. */
    public boolean needsDeviceKeys() {
        return version == VERSION_DEVICE_KEY;
    }

    /**
     * Recovers the content key: version 2 with the fixed QR-only secret (the
     * number is ignored), version 1 with the license number; fails when the
     * license number is wrong or missing.
     */
    public byte[] unwrapKey(String licenseNumber) throws UserException {
        return unwrapKey(licenseNumber, null);
    }

    /**
     * Recovers the content key; version 3 licenses need the device keys of the
     * installation they were issued for (pauCrypto.ts unwrapLicenseKey).
     */
    public byte[] unwrapKey(String licenseNumber, DeviceKeys device) throws UserException {
        if (version == VERSION_DEVICE_KEY) {
            if (device == null) throw new UserException("This license needs the device keys of the Learning Explorer it was issued for.");
            if (!"m".equals(type) || bindId == null || bindId.isEmpty() || ephemeral == null || deviceKeyFingerprint == null) throw new UserException("This license is damaged.");
            if (!deviceKeyFingerprint.equals(device.fingerprint())) throw new UserException(OTHER_INSTALLATION);
            return device.unwrapLicense(ephemeral, wrapped, licenseId, bindId, deviceKeyFingerprint, wrapAad());
        }
        String secret = QR_ONLY_WRAP_SECRET;
        if (needsNumber()) {
            if (licenseNumber == null || normalizeNumber(licenseNumber).isEmpty())
                throw new UserException("This older license needs its license number. Enter the number you received with the QR code.");
            secret = licenseNumber;
        }
        byte[] wrapKey = Scrypt.derive(Bytes.utf8(normalizeNumber(secret)), Bytes.utf8("slsp-license/1|" + licenseId + "|" + (bindId == null ? "" : bindId)), KDF_N, KDF_R, KDF_P, 32);
        try {
            return AesGcm.decrypt(wrapped, wrapKey, wrapAad());
        } catch (AesGcm.AuthException e) {
            throw new UserException("The license number does not match this license QR code.");
        } finally {
            Bytes.wipe(wrapKey);
        }
    }

    /** AAD of the content key wrap (licenseWrapAad). */
    private byte[] wrapAad() {
        return Bytes.utf8("slsp-license-wrap/1|" + licenseId + "|" + courseId + "|" + packageId + "|" + keyId);
    }

    /** Parses ISO-8601 timestamps as written by JavaScript (with or without milliseconds, Z or offset). */
    public static Date parseIso(String s) {
        if (s == null) return null;
        String v = s.trim();
        if (v.endsWith("Z")) v = v.substring(0, v.length() - 1) + "+0000";
        else if (v.length() > 6 && (v.charAt(v.length() - 6) == '+' || v.charAt(v.length() - 6) == '-') && v.charAt(v.length() - 3) == ':')
            v = v.substring(0, v.length() - 3) + v.substring(v.length() - 2);
        String[] patterns = {"yyyy-MM-dd'T'HH:mm:ss.SSSZ", "yyyy-MM-dd'T'HH:mm:ssZ", "yyyy-MM-dd'T'HH:mmZ", "yyyy-MM-dd"};
        for (String p : patterns) {
            SimpleDateFormat f = new SimpleDateFormat(p, Locale.ROOT);
            f.setLenient(false);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            ParsePosition pos = new ParsePosition(0);
            Date d = f.parse(v, pos);
            if (d != null && pos.getIndex() == v.length()) return d;
        }
        return null;
    }

    public static String isoNow() {
        return iso(System.currentTimeMillis());
    }

    public static String iso(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(ms));
    }
}
