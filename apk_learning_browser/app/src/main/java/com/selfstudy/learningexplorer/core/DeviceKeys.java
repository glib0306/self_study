package com.selfstudy.learningexplorer.core;

import org.json.JSONException;
import org.json.JSONObject;

import java.math.BigInteger;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * This installation's device keys (shared/license.ts "Device keys"): two NIST
 * P-256 key pairs created on first use, the device encryption key (ECDH, to
 * which version 3 licenses are encrypted) and the device signing key (ECDSA
 * P-256 / SHA-256, which signs purchase requests and sync files). Public keys
 * travel as the 65-byte uncompressed point (04 || X || Y). The private halves
 * are kept only in SecretBox-protected form ({@link #serialize}).
 *
 * Pure Java (java.security / javax.crypto, the platform provider on Android)
 * so it runs in the JVM unit tests; the formats match
 * windows_learning_browser/electron/services/pauCrypto.ts byte for byte.
 */
public final class DeviceKeys {
    /** SPKI DER header of a P-256 public key; the 65-byte point follows. */
    private static final byte[] P256_SPKI_PREFIX = hex("3059301306072a8648ce3d020106082a8648ce3d030107034200");
    public static final String ECIES_LABEL = "slsp-license-ecies/3";
    public static final int FINGERPRINT_HEX = 32;
    public static final String REQUEST_PREFIX = "SLSP-REQ2";
    public static final String REQUEST_PREFIX_LEGACY = "SLSP-REQ1";
    public static final String INVALID_KEY = "The device key is invalid.";
    public static final String DAMAGED = "The device keys are damaged.";

    public final PrivateKey encPrivate;
    public final byte[] encPublic;
    public final PrivateKey signPrivate;
    public final byte[] signPublic;

    private DeviceKeys(PrivateKey encPrivate, byte[] encPublic, PrivateKey signPrivate, byte[] signPublic) {
        this.encPrivate = encPrivate;
        this.encPublic = encPublic;
        this.signPrivate = signPrivate;
        this.signPublic = signPublic;
    }

    /* ---------------- creation and storage ---------------- */

    public static DeviceKeys generate() {
        try {
            KeyPair enc = newPair();
            KeyPair sig = newPair();
            return new DeviceKeys(enc.getPrivate(), point(enc.getPublic()), sig.getPrivate(), point(sig.getPublic()));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("P-256 keys are not available on this device.", e);
        }
    }

    private static KeyPair newPair() throws GeneralSecurityException {
        KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
        g.initialize(new ECGenParameterSpec("secp256r1"));
        return g.generateKeyPair();
    }

    /** JSON {v:1, ep, eq, sp, sq}: PKCS#8 private keys and raw public points (Base64), for SecretBox. */
    public byte[] serialize() {
        try {
            return Bytes.utf8(new JSONObject().put("v", 1).put("ep", Bytes.base64(encPrivate.getEncoded())).put("eq", Bytes.base64(encPublic))
                .put("sp", Bytes.base64(signPrivate.getEncoded())).put("sq", Bytes.base64(signPublic)).toString());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Reads {@link #serialize} output and checks that the public halves belong to the private halves. */
    public static DeviceKeys parse(byte[] data) throws UserException {
        DeviceKeys k;
        try {
            JSONObject o = new JSONObject(Bytes.utf8(data));
            if (o.optInt("v") != 1) throw new UserException(DAMAGED);
            KeyFactory f = KeyFactory.getInstance("EC");
            k = new DeviceKeys(f.generatePrivate(new PKCS8EncodedKeySpec(Bytes.fromBase64(o.getString("ep")))), checkPoint(Bytes.fromBase64(o.getString("eq"))),
                f.generatePrivate(new PKCS8EncodedKeySpec(Bytes.fromBase64(o.getString("sp")))), checkPoint(Bytes.fromBase64(o.getString("sq"))));
        } catch (JSONException | GeneralSecurityException | IllegalArgumentException e) {
            throw new UserException(DAMAGED);
        }
        // Encryption key: ECDH with a fresh key pair must agree from both sides. Signing key: a test signature must verify.
        try {
            KeyPair probe = newPair();
            boolean encOk = Bytes.equal(ecdh(probe.getPrivate(), publicKey(k.encPublic)), ecdh(k.encPrivate, probe.getPublic()));
            byte[] msg = Bytes.utf8("slsp-device-key-check");
            if (!encOk || !verify(msg, k.sign(msg), k.signPublic)) throw new UserException(DAMAGED);
        } catch (GeneralSecurityException e) {
            throw new UserException(DAMAGED);
        }
        return k;
    }

    /* ---------------- points, fingerprints, KDF ---------------- */

    /** Checks a raw uncompressed P-256 point (04 || X || Y) and returns it. */
    public static byte[] checkPoint(byte[] raw) throws UserException {
        if (raw == null || raw.length != 65 || raw[0] != 4) throw new UserException(INVALID_KEY);
        return raw;
    }

    /** SPKI DER of a raw P-256 public point. */
    public static byte[] spki(byte[] raw) throws UserException {
        return Bytes.concat(P256_SPKI_PREFIX, checkPoint(raw));
    }

    /** Raw point of a P-256 public key, from its affine coordinates (independent of the provider's encoding). */
    public static byte[] point(PublicKey key) {
        ECPublicKey k = (ECPublicKey) key;
        return Bytes.concat(new byte[] {4}, fixed32(k.getW().getAffineX()), fixed32(k.getW().getAffineY()));
    }

    private static byte[] fixed32(BigInteger v) {
        byte[] b = v.toByteArray();
        if (b.length == 32) return b;
        byte[] out = new byte[32];
        if (b.length > 32) System.arraycopy(b, b.length - 32, out, 0, 32);
        else System.arraycopy(b, 0, out, 32 - b.length, b.length);
        return out;
    }

    public static PublicKey publicKey(byte[] raw) throws UserException {
        try {
            return KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(spki(raw)));
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            throw new UserException(INVALID_KEY);
        }
    }

    /** Fingerprint of a device encryption public key (version 3 payload field d). */
    public static String fingerprint(byte[] encPublic) throws UserException {
        return Bytes.sha256Hex(checkPoint(encPublic)).substring(0, FINGERPRINT_HEX);
    }

    public String fingerprint() {
        try {
            return fingerprint(encPublic);
        } catch (UserException e) {
            throw new IllegalStateException(e);
        }
    }

    /** ECDH shared secret: the x coordinate, 32 bytes (as Node's computeSecret). */
    static byte[] ecdh(PrivateKey priv, PublicKey pub) throws GeneralSecurityException {
        KeyAgreement ka = KeyAgreement.getInstance("ECDH");
        ka.init(priv);
        ka.doPhase(pub, true);
        byte[] z = ka.generateSecret();
        if (z.length == 32) return z;
        byte[] out = fixed32(new BigInteger(1, z));
        Bytes.wipe(z);
        return out;
    }

    /** HKDF-SHA256 (RFC 5869) with one 32-byte output block. */
    public static byte[] hkdf32(byte[] ikm, String salt, String info) {
        try {
            Mac m = Mac.getInstance("HmacSHA256");
            m.init(new SecretKeySpec(Bytes.utf8(salt), "HmacSHA256"));
            byte[] prk = m.doFinal(ikm);
            m.init(new SecretKeySpec(prk, "HmacSHA256"));
            m.update(Bytes.utf8(info));
            m.update((byte) 1);
            byte[] out = m.doFinal();
            Bytes.wipe(prk);
            return out;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Wrapping key of a version 3 license (shared/license.ts). */
    static byte[] wrapKey(byte[] z, String licenseId, String bindId, String fingerprint) {
        return hkdf32(z, ECIES_LABEL, ECIES_LABEL + "|" + licenseId + "|" + bindId + "|" + fingerprint);
    }

    /**
     * Recovers a version 3 license's content key: ECDH of the device encryption
     * private key with the issuer's ephemeral point, HKDF, AES-256-GCM.
     */
    byte[] unwrapLicense(byte[] ephemeral, byte[] wrapped, String licenseId, String bindId, String fingerprint, byte[] aad) throws UserException {
        byte[] z;
        try {
            z = ecdh(encPrivate, publicKey(ephemeral));
        } catch (GeneralSecurityException | UserException e) {
            throw new UserException("This license is damaged.");
        }
        byte[] key = wrapKey(z, licenseId, bindId, fingerprint);
        try {
            return AesGcm.decrypt(wrapped, key, aad);
        } catch (AesGcm.AuthException e) {
            throw new UserException("The course key in this license QR code cannot be opened. Ask the administrator for a new license.");
        } finally {
            Bytes.wipe(z);
            Bytes.wipe(key);
        }
    }

    /* ---------------- signatures ---------------- */

    /** A signer with the device signing key (ECDSA P-256 / SHA-256, DER), for streamed data. */
    public Signature signer() {
        try {
            Signature s = Signature.getInstance("SHA256withECDSA");
            s.initSign(signPrivate);
            return s;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    public byte[] sign(byte[] data) {
        try {
            Signature s = signer();
            s.update(data);
            return s.sign();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Verifies a device signature with a raw public point. */
    public static boolean verify(byte[] data, byte[] signature, byte[] signPublic) {
        try {
            return PauPackage.verifySignature(data, signature, spki(signPublic));
        } catch (UserException e) {
            return false;
        }
    }

    /* ---------------- purchase requests (SLSP-REQ2) ---------------- */

    /**
     * SLSP-REQ2.&lt;base64url(body JSON)&gt;.&lt;base64url(DER signature over the exact JSON bytes)&gt;
     * with body {v:2, c, p, m, t (max 60 characters), at, ek, sk, r?}.
     */
    public String purchaseRequest(String courseId, String packageId, String machineId, String courseTitle, String at, String rebindLicenseId) {
        try {
            JSONObject body = new JSONObject().put("v", 2).put("c", courseId).put("p", packageId).put("m", machineId)
                .put("t", courseTitle.length() > 60 ? courseTitle.substring(0, 60) : courseTitle).put("at", at)
                .put("ek", Bytes.base64url(encPublic)).put("sk", Bytes.base64url(signPublic));
            if (rebindLicenseId != null) body.put("r", rebindLicenseId);
            byte[] json = Bytes.utf8(body.toString());
            return REQUEST_PREFIX + "." + Bytes.base64url(json) + "." + Bytes.base64url(sign(json));
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** A verified purchase request (as the issuers read it). */
    public static final class Request {
        public final String code;
        public final JSONObject body;
        public final byte[] encKey;
        public final byte[] signKey;

        Request(String code, JSONObject body, byte[] encKey, byte[] signKey) {
            this.code = code;
            this.body = body;
            this.encKey = encKey;
            this.signKey = signKey;
        }
    }

    private static final Pattern REQUEST = Pattern.compile("SLSP-REQ2\\.([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)");

    /** Finds and verifies a purchase request with the rules of pauCrypto.ts readPurchaseRequest. */
    public static Request readPurchaseRequest(String text) throws UserException {
        String t = text == null ? "" : text;
        final String invalid = "This is not a valid license request code.";
        if (t.length() > 64 * 1024) throw new UserException(invalid);
        Matcher m = REQUEST.matcher(t);
        if (!m.find()) {
            if (t.contains(REQUEST_PREFIX_LEGACY + "."))
                throw new UserException("This purchase request was made by an older Learning Explorer that cannot receive a device-bound license. Update Learning Explorer and send a new request.");
            throw new UserException(invalid);
        }
        byte[] json = Bytes.fromBase64(m.group(1));
        JSONObject body;
        try {
            body = new JSONObject(Bytes.utf8(json));
        } catch (JSONException e) {
            throw new UserException(invalid);
        }
        if (body.optInt("v") != 2 || !str(body, "c", 64) || !str(body, "p", 64) || !str(body, "m", 64) || !LicenseToken.MACHINE_ID.matcher(body.optString("m")).matches()
            || !str(body, "ek", 100) || !str(body, "sk", 100) || (body.has("r") && !str(body, "r", 64)))
            throw new UserException(invalid);
        byte[] encKey;
        byte[] signKey;
        try {
            encKey = checkPoint(Bytes.fromBase64(body.optString("ek")));
            signKey = checkPoint(Bytes.fromBase64(body.optString("sk")));
            ecdh(newPair().getPrivate(), publicKey(encKey));
        } catch (UserException | GeneralSecurityException | IllegalArgumentException e) {
            throw new UserException("The device key in this request is invalid.");
        }
        if (!verify(json, Bytes.fromBase64(m.group(2)), signKey))
            throw new UserException("The purchase request signature is invalid; the request was changed after the student made it.");
        return new Request(m.group(), body, encKey, signKey);
    }

    private static boolean str(JSONObject o, String k, int max) {
        Object v = o.opt(k);
        return v instanceof String && !((String) v).isEmpty() && ((String) v).length() <= max;
    }

    private static byte[] hex(String s) {
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
        return b;
    }
}
