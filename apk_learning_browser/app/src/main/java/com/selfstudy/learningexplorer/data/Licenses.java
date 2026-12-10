package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.DeviceKeys;
import com.selfstudy.learningexplorer.core.LicenseCompact;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Course license verification (SRS 6.5, 6.6, 7.2). A license is checked when
 * it is activated and again every time its course is opened: the publisher
 * signature, course, package and key ids, this device, the expiry date with a
 * clock-rollback guard, and that the stored record still matches the signed
 * token. The content key is kept only in {@link SecretBox}-protected form.
 * A license that the administrator revoked or deactivated in the QR License
 * Generator (signed .slspstatus file, {@link SyncFiles}) blocks its course
 * until a newer status file activates it again.
 *
 * Device keys (shared/license.ts "Device keys"): two P-256 key pairs created
 * on first use and stored SecretBox-protected (setting deviceKeys). Purchase
 * requests (SLSP-REQ2) carry their public halves and are signed with the
 * device signing key; device-bound licenses (payload version 3) are encrypted
 * to the device encryption key, so only this installation can open them. The
 * signing key also signs the .slspsync files ({@link SyncFiles}).
 */
public final class Licenses implements Library.KeyProvider {
    private static final long CLOCK_TOLERANCE_MS = 6L * 60 * 60 * 1000;
    public static final String REQUEST_PREFIX = DeviceKeys.REQUEST_PREFIX;
    private static final String SETTING_DEVICE_KEYS = "deviceKeys";
    /** States of a license blocked by the administrator (status file). */
    public static final String REVOKED = SyncFiles.REVOKED;
    public static final String DEACTIVATED = SyncFiles.DEACTIVATED;
    private static final String SELECT = "SELECT id, course_id, package_id, key_id, token, license_type, bind_id, issued_at, expires_at, activated_at, number_hint, protected_key, last_verified_at, revoked FROM licenses";

    public static final class Info {
        public String id;
        public String courseId;
        public String courseTitle;
        public String packageId;
        public boolean machineBound;
        public String bindId;
        public boolean boundToThisDevice;
        public String issuedAt;
        public String activatedAt;
        public String expiresAt;
        /** active | expired | invalid | revoked | deactivated */
        public String state;
        public String reason;
        public String lastVerifiedAt;
        /** Null for QR-only (version 2) licenses. */
        public String maskedNumber;
        /** From {@link #inspect}: true for an older (version 1) license that needs its license number. */
        public boolean needsNumber;
        public String token;
        /** Status from the last applied .slspstatus entry (issued, activated, deactivated, revoked), or null. */
        public String serverStatus;
        public String serverStatusAt;
        public String serverReason;
    }

    private final Store store;
    private DeviceKeys deviceKeyCache;

    Licenses(Store store) {
        this.store = store;
    }

    /* ---------------- device keys ---------------- */

    /**
     * This installation's device keys, created on first use. If the stored keys
     * cannot be read (the device's secure storage changed, e.g. after a backup
     * was restored on another device) new keys are created; licenses issued for
     * the old keys must then be requested again.
     */
    public synchronized DeviceKeys deviceKeys() throws UserException {
        if (deviceKeyCache != null) return deviceKeyCache;
        String stored = store.db.setting(SETTING_DEVICE_KEYS);
        if (stored != null) {
            try {
                deviceKeyCache = DeviceKeys.parse(store.secrets.unprotect(stored));
                return deviceKeyCache;
            } catch (UserException | RuntimeException e) {
                store.audit("device_keys_unreadable", "device", null, e.getMessage());
            }
        }
        DeviceKeys keys = DeviceKeys.generate();
        String protectedKeys;
        try {
            protectedKeys = store.secrets.protect(keys.serialize());
        } catch (RuntimeException e) {
            throw new UserException("Secure storage is not available on this device; the device keys cannot be stored safely.");
        }
        store.db.setSetting(SETTING_DEVICE_KEYS, protectedKeys);
        store.audit(stored != null ? "device_keys_replaced" : "device_keys_created", "device", null, "");
        deviceKeyCache = keys;
        return keys;
    }

    /** Fingerprint of the device encryption key when the keys already exist (never creates them), else null. */
    private String existingFingerprint() {
        if (deviceKeyCache == null && store.db.setting(SETTING_DEVICE_KEYS) == null) return null;
        try {
            return deviceKeys().fingerprint();
        } catch (UserException | RuntimeException e) {
            return null;
        }
    }

    /** Unit tests only: forgets the cached keys so the stored ones are read again. */
    synchronized void forgetDeviceKeysForTests() {
        deviceKeyCache = null;
    }

    private LicenseToken.Problem problemOf(LicenseToken t) {
        return t.problem(store.library.packageInfo(t.courseId), store.deviceId, t.needsDeviceKeys() ? existingFingerprint() : null, System.currentTimeMillis(), t.expiresAt != null && clockRolledBack());
    }

    /** True when the device clock is earlier than a time this app has already seen. */
    public boolean clockRolledBack() {
        String mark = store.db.setting("clockWatermark");
        long now = System.currentTimeMillis();
        long m = mark == null ? 0 : Long.parseLong(mark);
        if (mark != null && now + CLOCK_TOLERANCE_MS < m) return true;
        if (now > m) store.db.setSetting("clockWatermark", String.valueOf(now));
        return false;
    }

    private LicenseToken.Problem evaluate(ContentValues r) {
        if (r.getAsInteger("revoked") != 0) return problem(LicenseToken.INVALID, "The license was deactivated on this device.");
        LicenseToken.Problem blocked = blocked(store.sync.licenseStatus(r.getAsString("id")));
        if (blocked != null) return blocked;
        LicenseToken t;
        try {
            t = LicenseToken.parse(r.getAsString("token"), store.library.trustedKeys());
        } catch (UserException e) {
            return problem(LicenseToken.INVALID, e.getMessage());
        }
        // The stored columns must match the signed token (no tampering with the database).
        if (!t.licenseId.equals(r.getAsString("id")) || !t.courseId.equals(r.getAsString("course_id")) || !t.packageId.equals(r.getAsString("package_id"))
            || !t.keyId.equals(r.getAsString("key_id")) || !eq(t.bindId, r.getAsString("bind_id")) || !eq(t.expiresAt, r.getAsString("expires_at")))
            return problem(LicenseToken.INVALID, TAMPERED_REASON);
        return problemOf(t);
    }

    private static final String TAMPERED_REASON = "The stored license record does not match its signed token.";

    /** Titles of courses whose stored license differs from its signed token (an edited database). */
    public List<String> tamperedCourses() {
        List<String> out = new ArrayList<>();
        for (ContentValues r : store.db.rows(SELECT)) {
            LicenseToken.Problem p = evaluate(r);
            if (p != null && TAMPERED_REASON.equals(p.reason)) {
                Library.Pkg pkg = store.library.find(r.getAsString("course_id"));
                out.add(pkg == null ? r.getAsString("course_id") : pkg.title);
            }
        }
        return out;
    }

    /** The problem of a license revoked or deactivated by the administrator, or null. */
    private static LicenseToken.Problem blocked(ContentValues status) {
        String st = status == null ? null : status.getAsString("status");
        if (REVOKED.equals(st)) return problem(REVOKED, "License revoked by the administrator.");
        if (DEACTIVATED.equals(st)) return problem(DEACTIVATED, "License deactivated by the administrator.");
        return null;
    }

    private static boolean eq(String a, String b) {
        return a == null ? b == null : a.equals(b);
    }

    private static LicenseToken.Problem problem(String state, String reason) {
        return new LicenseToken.Problem(state, reason);
    }

    private Info toInfo(ContentValues r, LicenseToken.Problem p) {
        Info i = new Info();
        i.id = r.getAsString("id");
        i.courseId = r.getAsString("course_id");
        Library.Pkg pkg = store.library.find(i.courseId);
        i.courseTitle = pkg == null ? "(course not installed)" : pkg.title;
        i.packageId = r.getAsString("package_id");
        i.machineBound = "m".equals(r.getAsString("license_type"));
        i.bindId = r.getAsString("bind_id");
        i.boundToThisDevice = i.bindId != null && i.bindId.equalsIgnoreCase(store.deviceId);
        i.issuedAt = r.getAsString("issued_at");
        i.activatedAt = r.getAsString("activated_at");
        i.expiresAt = r.getAsString("expires_at");
        i.state = p == null ? LicenseToken.ACTIVE : p.state;
        i.reason = p == null ? "Authorized" : p.reason;
        i.lastVerifiedAt = r.getAsString("last_verified_at");
        String hint = r.getAsString("number_hint");
        // Empty for QR-only (version 2) licenses: there is no license number.
        i.maskedNumber = hint == null || hint.isEmpty() ? null : "****-****-****-" + hint;
        i.token = r.getAsString("token");
        ContentValues st = store.sync.licenseStatus(i.id);
        if (st != null) {
            i.serverStatus = st.getAsString("status");
            i.serverStatusAt = st.getAsString("updated_at");
            i.serverReason = st.getAsString("reason");
        }
        return i;
    }

    private List<ContentValues> rows(String courseId) {
        return courseId == null ? store.db.rows(SELECT + " ORDER BY activated_at DESC") : store.db.rows(SELECT + " WHERE course_id = ? ORDER BY activated_at DESC", courseId);
    }

    /** The license that authorises a course, or the most relevant failing one; null when none. */
    public Info status(String courseId) {
        List<ContentValues> rows = rows(courseId);
        if (rows.isEmpty()) return null;
        Info first = null;
        for (ContentValues r : rows) {
            Info i = toInfo(r, evaluate(r));
            if (LicenseToken.ACTIVE.equals(i.state)) return i;
            if (first == null) first = i;
        }
        return first;
    }

    public List<Info> list() {
        List<Info> out = new ArrayList<>();
        for (ContentValues r : rows(null)) out.add(toInfo(r, evaluate(r)));
        return out;
    }

    /** Verifies the license of a course now and records the check. */
    public Info verify(String courseId) throws UserException {
        Info i = status(courseId);
        if (i == null) throw new UserException("No license is activated for this course on this device.");
        if (LicenseToken.ACTIVE.equals(i.state)) {
            i.lastVerifiedAt = LicenseToken.isoNow();
            store.db.exec("UPDATE licenses SET last_verified_at = ? WHERE id = ?", i.lastVerifiedAt, i.id);
        }
        store.audit("verify", "license", i.id, i.state + (LicenseToken.ACTIVE.equals(i.state) ? "" : ": " + i.reason));
        return i;
    }

    /** Releases the content key only for a currently valid license. */
    @Override
    public byte[] contentKey(String courseId) throws UserException {
        List<ContentValues> rows = rows(courseId);
        if (rows.isEmpty()) throw new UserException("This course is not authorized on this device. Activate a license on the License (QR) page.");
        String reason = "";
        for (ContentValues r : rows) {
            LicenseToken.Problem p = evaluate(r);
            if (p != null) {
                if (reason.isEmpty()) reason = p.reason;
                continue;
            }
            try {
                byte[] key = store.secrets.unprotect(r.getAsString("protected_key"));
                store.db.exec("UPDATE licenses SET last_verified_at = ? WHERE id = ?", LicenseToken.isoNow(), r.getAsString("id"));
                return key;
            } catch (RuntimeException e) {
                reason = "The stored license key cannot be read on this device. Activate the license again.";
            }
        }
        throw new UserException("Access denied: " + reason);
    }

    /** Checks a token without the license number, so the screen can show what it is for. */
    public Info inspect(String token) throws UserException {
        LicenseToken t = LicenseToken.parse(token, store.library.trustedKeys());
        Info i = new Info();
        i.courseId = t.courseId;
        Library.Pkg pkg = store.library.find(t.courseId);
        i.courseTitle = pkg == null ? null : pkg.title;
        i.machineBound = "m".equals(t.type);
        i.bindId = t.bindId;
        i.expiresAt = t.expiresAt;
        i.needsNumber = t.needsNumber();
        LicenseToken.Problem p = problemOf(t);
        i.state = p == null ? LicenseToken.ACTIVE : p.state;
        i.reason = p == null ? null : p.reason;
        return i;
    }

    /** Activates a license from its QR text and the separately delivered license number. Worker thread. */
    public Info activate(String token, String licenseNumber) throws Exception {
        if (token == null || token.trim().isEmpty()) throw new UserException("This is not a course license QR code.");
        // A compact SLSP3 QR is stored in its classic SLSP1 / SLSP2 form (the signed text).
        final String text = LicenseCompact.expand(token);
        final LicenseToken t = LicenseToken.parse(text, store.library.trustedKeys());
        // Version 2 licenses (QR-only) need no number; older version 1 licenses do.
        store.integrity.requireNotLocked();
        if (t.needsNumber() && (licenseNumber == null || LicenseToken.normalizeNumber(licenseNumber).length() < 8 || licenseNumber.length() > 100))
            throw new UserException("This older license needs its license number. Enter the number you received with the QR code.");
        Library.Pkg pkg = store.library.find(t.courseId);
        if (pkg == null) throw new UserException("Import the course package (.pau) for this license first.");
        LicenseToken.Problem p = problemOf(t);
        // A license the administrator revoked (status file imported before activation) cannot be activated.
        if (p == null) p = blocked(store.sync.licenseStatus(t.licenseId));
        if (p != null) {
            store.audit("activate_rejected", "license", t.licenseId, p.reason);
            throw new UserException(p.reason);
        }
        byte[] key;
        try {
            key = t.unwrapKey(licenseNumber, t.needsDeviceKeys() ? deviceKeys() : null);
        } catch (UserException e) {
            store.audit("activate_rejected", "license", t.licenseId, t.needsNumber() ? "wrong license number" : "content key cannot be opened");
            if (t.needsNumber() || e.getMessage().contains("another installation")) throw e;
            throw new UserException("The course key in this license QR code cannot be opened. Ask the administrator for a new license.");
        }
        try {
            // Proves the key opens this package (GCM authentication of the course content).
            store.library.decryptWith(t.courseId, key);
            final String hint = t.needsNumber() ? LicenseToken.normalizeNumber(licenseNumber) : "";
            final String protectedKey = store.secrets.protect(key);
            final String now = LicenseToken.isoNow();
            store.db.tx(() -> {
                store.db.exec("DELETE FROM licenses WHERE id = ?", t.licenseId);
                store.db.exec("INSERT INTO licenses (id, course_id, package_id, key_id, token, license_type, bind_id, issued_at, expires_at, activated_at, number_hint, protected_key, last_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    t.licenseId, t.courseId, t.packageId, t.keyId, text, t.type, t.bindId, t.issuedAt, t.expiresAt, now, hint.substring(Math.max(0, hint.length() - 4)), protectedKey, now);
                store.integrity.recordProof(t.courseId, t.licenseId, text, t.publisherFingerprint);
            });
        } finally {
            Bytes.wipe(key);
        }
        store.library.unload(t.courseId);
        store.audit("activate", "license", t.licenseId, pkg.title);
        store.activity("license", "License activated", pkg.title);
        Student s = store.student();
        store.outbox.record(SyncOutbox.LICENSE, t.licenseId, "activate", new JSONObject().put("courseId", t.courseId).put("packageId", t.packageId)
            .put("deviceId", store.deviceId).put("type", t.type).put("activatedAt", LicenseToken.isoNow()), s == null ? null : s.id);
        Info info = status(t.courseId);
        if (info == null) throw new UserException("The license could not be stored.");
        return info;
    }

    /** Deactivates a license on this device (the stored key is deleted). */
    public void remove(String licenseId) throws Exception {
        ContentValues r = store.db.row(SELECT + " WHERE id = ?", licenseId);
        if (r == null) throw new UserException("License not found.");
        store.db.exec("DELETE FROM licenses WHERE id = ?", licenseId);
        store.library.unload(r.getAsString("course_id"));
        store.audit("deactivate", "license", licenseId, null);
        Student s = store.student();
        store.outbox.record(SyncOutbox.LICENSE, licenseId, "deactivate", new JSONObject().put("courseId", r.getAsString("course_id")).put("deviceId", store.deviceId), s == null ? null : s.id);
    }

    /**
     * Purchase (or re-binding) request (SRS 6.6), the same "SLSP-REQ2" format
     * as on Windows: course, package, this device identifier and the public
     * halves of the device keys, signed with the device signing key. It
     * contains no secret.
     */
    public String purchaseRequest(String courseId, String rebindLicenseId) throws Exception {
        Library.Pkg pkg = store.library.packageFor(courseId);
        // A cracked device sends only its HX- ID: the generator refuses it and offers the unlock code.
        if (store.integrity.cracked()) return store.displayDeviceId();
        String code = deviceKeys().purchaseRequest(pkg.courseId, pkg.id, store.deviceId, pkg.title, LicenseToken.isoNow(), rebindLicenseId);
        store.audit(rebindLicenseId != null ? "rebind_request" : "purchase_request", "license", rebindLicenseId, pkg.title);
        return code;
    }

    /** Request text file content (first line: device ID, readable by the Problem Editor). */
    public String purchaseRequestFile(String courseId, String rebindLicenseId) throws Exception {
        Library.Pkg pkg = store.library.packageFor(courseId);
        String code = purchaseRequest(courseId, rebindLicenseId);
        StringBuilder b = new StringBuilder();
        b.append(store.displayDeviceId()).append("\r\n\r\n");
        b.append("# Course license request (Self-Learning Support Program)\r\n");
        b.append("# Course: ").append(pkg.title).append("\r\n");
        b.append("# Course ID: ").append(pkg.courseId).append("\r\n");
        b.append("# Package ID: ").append(pkg.id).append("\r\n");
        b.append("# Machine ID: ").append(store.displayDeviceId()).append("\r\n");
        if (rebindLicenseId != null) b.append("# Re-bind license: ").append(rebindLicenseId).append("\r\n");
        b.append("# Request code: ").append(code).append("\r\n");
        return b.toString();
    }
}
