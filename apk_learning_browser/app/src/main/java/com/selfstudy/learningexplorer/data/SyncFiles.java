package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;
import android.os.Build;

import com.selfstudy.learningexplorer.BuildConfig;
import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.DeviceKeys;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.PauPackage;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.security.Signature;
import java.security.SignatureException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Offline synchronisation by file exchange (SRS 7.4, 8.4). There is no sync
 * server: this app and the QR License Generator each keep their own database
 * and exchange files, e.g. through the "walbong" folder or a USB stick. The
 * rules are those of QR_license_generator/shared/syncfile.ts (normative):
 *
 *  - .slspsync (device to generator): the {@link SyncOutbox} rows as changes,
 *    changeId = outbox row id, so the generator applies each change at most
 *    once per device. Only rows not yet exported are written, unless "export
 *    all again" is chosen; rows are marked exported only after the file was
 *    completely written. Payloads are limited to the documented fields, so no
 *    password hash, face template, license number or content key can leave
 *    the device. The file is the signed envelope of syncfile.ts version 2
 *    (SignedSyncFile): body = base64url of the SyncFile JSON bytes, signature
 *    = ECDSA P-256 / SHA-256 (DER, base64url) over those bytes with this
 *    installation's device signing key, deviceKey = its public point.
 *  - .slspstatus (generator to device): license status entries signed with the
 *    generator's issuer key; accepted like an SLSP2 license (issuer
 *    certificate signed by a trusted publisher, valid now, course scope). An
 *    entry is applied only when it is newer than the one already applied for
 *    that license, so an older file never undoes a newer revocation. Revoked
 *    and deactivated licenses block their course ({@link Licenses}).
 */
public final class SyncFiles {
    public static final String SYNC_FILE_FORMAT = "slsp-sync";
    public static final String SYNC_FILE_EXTENSION = ".slspsync";
    /** Version 2: signed envelope (SignedSyncFile); the generator rejects unsigned version 1 files. */
    public static final int SYNC_FILE_VERSION = 2;
    public static final long MAX_SYNC_FILE_BYTES = 64L * 1024 * 1024;
    public static final String PLATFORM = "android";

    public static final String STATUS_FILE_FORMAT = "slsp-license-status";
    public static final String STATUS_FILE_EXTENSION = ".slspstatus";
    public static final int STATUS_FILE_VERSION = 1;
    /** Status files list one entry per license; far below the sync file limit. */
    public static final long MAX_STATUS_FILE_BYTES = 16L * 1024 * 1024;

    public static final String ISSUED = "issued";
    public static final String ACTIVATED = "activated";
    public static final String DEACTIVATED = "deactivated";
    public static final String REVOKED = "revoked";
    private static final List<String> STATUSES = Arrays.asList(ISSUED, ACTIVATED, DEACTIVATED, REVOKED);

    /** Payload fields per entity (syncfile.ts SyncChange); anything else is never exported. */
    private static final Map<String, List<String>> PAYLOAD_FIELDS = new HashMap<>();
    private static final Map<String, List<String>> OPS = new HashMap<>();

    static {
        PAYLOAD_FIELDS.put(SyncOutbox.STUDENT, Arrays.asList("id", "username", "displayName", "updatedAt"));
        PAYLOAD_FIELDS.put(SyncOutbox.LICENSE, Arrays.asList("courseId", "packageId", "deviceId", "type", "activatedAt"));
        PAYLOAD_FIELDS.put(SyncOutbox.PROGRESS, Arrays.asList("courseId", "sectionId", "status", "completedAt"));
        PAYLOAD_FIELDS.put(SyncOutbox.RESULT, Arrays.asList("studentId", "studentName", "courseId", "courseTitle", "assessmentId", "assessmentTitle", "score", "totalScore",
            "percent", "passed", "categoryScores", "questionFractions", "takenAt"));
        PAYLOAD_FIELDS.put(SyncOutbox.SCORE, Arrays.asList("seq", "kind", "delta", "balance", "courseId", "refId", "description", "at"));
        OPS.put(SyncOutbox.STUDENT, Arrays.asList("create", "update", "delete"));
        OPS.put(SyncOutbox.LICENSE, Arrays.asList("activate", "deactivate"));
        OPS.put(SyncOutbox.PROGRESS, Collections.singletonList("upsert"));
        OPS.put(SyncOutbox.RESULT, Collections.singletonList("create"));
        OPS.put(SyncOutbox.SCORE, Collections.singletonList("create"));
    }

    private static final String SETTING_LAST_EXPORT = "syncLastExportAt";
    private static final String SETTING_LAST_STATUS = "statusLastImportAt";

    private final Store store;

    SyncFiles(Store store) {
        this.store = store;
    }

    /** A status that blocks the course on this device. */
    public static boolean statusBlocks(String status) {
        return REVOKED.equals(status) || DEACTIVATED.equals(status);
    }

    /** "HW-9C4A2E7B1D8F-20261208-1530.slspsync" in the device's local time (syncFileName). */
    public static String syncFileName(String deviceId, long ms) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(ms);
        return deviceId + "-" + String.format(Locale.ROOT, "%04d%02d%02d-%02d%02d", c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH),
            c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE)) + SYNC_FILE_EXTENSION;
    }

    /** A visible license status file name: "*.slspstatus" in any letter case, not hidden. */
    public static boolean isStatusFileName(String name) {
        if (name == null || name.startsWith(".")) return false;
        String n = name.toLowerCase(Locale.ROOT);
        return n.length() > STATUS_FILE_EXTENSION.length() && n.endsWith(STATUS_FILE_EXTENSION);
    }

    /* ---------------- export (.slspsync) ---------------- */

    /** The device name for the administrator: the name set in Settings, otherwise the device model. */
    public String deviceName() {
        String n = store.settings().deviceName;
        return n == null || n.isEmpty() ? defaultDeviceName() : n;
    }

    public static String defaultDeviceName() {
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
        String model = Build.MODEL == null ? "" : Build.MODEL.trim();
        String n = model.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT)) ? model : (maker + " " + model).trim();
        return Settings.deviceName(n.isEmpty() ? "Android" : n);
    }

    /** When the last .slspsync file was written, or null. */
    public String lastExportAt() {
        String s = store.db.setting(SETTING_LAST_EXPORT);
        return s != null ? s : store.outbox.lastSyncedAt();
    }

    /** One export: chosen before the file is created, filled in while it is written. */
    public static final class Export {
        public final boolean all;
        public final long exportedMs;
        public final String exportedAt;
        public final String fileName;
        /** Changes written, the highest change id written, bytes written (the whole envelope). */
        public int changes;
        public long maxChangeId;
        public long bytes;
        /** Rows left for a next file because this one reached the size limit. */
        public long remaining;
        /** Where the file was written (shown to the student). */
        public String location;
        boolean written;

        Export(boolean all, long ms, String deviceId) {
            this.all = all;
            this.exportedMs = ms;
            this.exportedAt = LicenseToken.iso(ms);
            this.fileName = syncFileName(deviceId, ms);
        }
    }

    /** Starts an export of the pending changes, or of all changes again. */
    public Export begin(boolean all) {
        return new Export(all, System.currentTimeMillis(), store.deviceId);
    }

    /**
     * Writes the signed .slspsync envelope to {@code out} (not closed). The
     * SyncFile JSON is streamed as base64url into the envelope's body while it
     * is signed. Stops before the file would exceed {@link #MAX_SYNC_FILE_BYTES};
     * the rest is left for the next export. Worker thread.
     */
    public void write(Export e, OutputStream out) throws Exception {
        DeviceKeys keys = store.licenses.deviceKeys();
        Writer w = new BufferedWriter(new OutputStreamWriter(out, Bytes.UTF8), 64 * 1024);
        StringBuilder env = new StringBuilder("{");
        field(env, "format", SYNC_FILE_FORMAT).append(',');
        env.append("\"formatVersion\":").append(SYNC_FILE_VERSION).append(',');
        field(env, "deviceId", store.deviceId).append(',');
        field(env, "deviceKey", Bytes.base64url(keys.signPublic)).append(',');
        env.append("\"body\":\"");
        w.write(env.toString());
        long envelopeBytes = Bytes.utf8(env.toString()).length;
        // The body grows by 4/3 in base64url; the signature (at most 72 bytes DER) and the closing need far less than 1 KiB.
        long limit = (MAX_SYNC_FILE_BYTES - envelopeBytes - 1024) / 4 * 3 - 16;
        BodyWriter body = new BodyWriter(w, keys.signer());
        StringBuilder head = new StringBuilder("{");
        field(head, "format", SYNC_FILE_FORMAT).append(',');
        head.append("\"formatVersion\":").append(SYNC_FILE_VERSION).append(',');
        field(head, "platform", PLATFORM).append(',');
        field(head, "deviceId", store.deviceId).append(',');
        field(head, "deviceName", deviceName()).append(',');
        field(head, "appVersion", BuildConfig.VERSION_NAME).append(',');
        field(head, "exportedAt", e.exportedAt).append(',');
        head.append("\"changes\":[");
        long bytes = body.write(head.toString());
        long after = 0;
        int count = 0;
        long maxId = 0;
        boolean full = false;
        while (!full) {
            List<ContentValues> rows = store.outbox.rows(after, e.all, 500);
            if (rows.isEmpty()) break;
            for (ContentValues r : rows) {
                long id = r.getAsLong("id");
                after = id;
                JSONObject change = change(r);
                if (change == null) {
                    maxId = id; // not a known change: skipped, and marked with the rest
                    continue;
                }
                byte[] text = Bytes.utf8((count > 0 ? "," : "") + change.toString());
                if (bytes + text.length > limit) {
                    full = true;
                    break;
                }
                bytes += body.write(text);
                count++;
                maxId = id;
            }
        }
        body.write("]}");
        String tail = "\",\"signature\":\"" + Bytes.base64url(body.finish()) + "\"}";
        w.write(tail);
        w.flush();
        e.changes = count;
        e.maxChangeId = maxId;
        e.bytes = envelopeBytes + body.chars + tail.length();
        e.remaining = store.db.count("SELECT COUNT(*) FROM sync_outbox WHERE id > ?" + (e.all ? "" : " AND synced_at IS NULL"), String.valueOf(maxId));
        e.written = true;
    }

    /** Streams body bytes as base64url (no padding) into the envelope and into the signature. */
    private static final class BodyWriter {
        private final Writer w;
        private final Signature sig;
        private final byte[] pending = new byte[3];
        private int npending;
        long chars;

        BodyWriter(Writer w, Signature sig) {
            this.w = w;
            this.sig = sig;
        }

        long write(String s) throws IOException, SignatureException {
            return write(Bytes.utf8(s));
        }

        long write(byte[] b) throws IOException, SignatureException {
            sig.update(b);
            int i = 0;
            while (npending > 0 && npending < 3 && i < b.length) pending[npending++] = b[i++];
            if (npending == 3) {
                emit(pending);
                npending = 0;
            }
            int whole = (b.length - i) / 3 * 3;
            if (whole > 0) {
                emit(java.util.Arrays.copyOfRange(b, i, i + whole));
                i += whole;
            }
            while (i < b.length) pending[npending++] = b[i++];
            return b.length;
        }

        private void emit(byte[] data) throws IOException {
            String s = Bytes.base64url(data);
            w.write(s);
            chars += s.length();
        }

        /** Writes the last partial group and returns the DER signature over all body bytes. */
        byte[] finish() throws IOException, SignatureException {
            if (npending > 0) emit(java.util.Arrays.copyOf(pending, npending));
            npending = 0;
            return sig.sign();
        }
    }

    private static StringBuilder field(StringBuilder b, String name, String value) {
        return b.append(JSONObject.quote(name)).append(':').append(JSONObject.quote(value == null ? "" : value));
    }

    /** One outbox row as a SyncChange, payload limited to the documented fields; null for an unknown entity or operation. */
    static JSONObject change(ContentValues r) {
        String entity = r.getAsString("entity");
        List<String> fields = PAYLOAD_FIELDS.get(entity);
        if (fields == null || !OPS.get(entity).contains(r.getAsString("op"))) return null;
        try {
            JSONObject stored;
            try {
                stored = new JSONObject(r.getAsString("payload"));
            } catch (JSONException bad) {
                stored = new JSONObject();
            }
            JSONObject payload = new JSONObject();
            for (String f : fields) if (stored.has(f)) payload.put(f, stored.get(f));
            String studentId = r.getAsString("student_id");
            return new JSONObject().put("changeId", r.getAsLong("id")).put("entity", entity).put("entityId", r.getAsString("entity_id")).put("op", r.getAsString("op"))
                .put("payload", payload).put("studentId", studentId == null ? JSONObject.NULL : studentId).put("createdAt", r.getAsString("created_at"));
        } catch (JSONException ex) {
            return null;
        }
    }

    /** Marks the written rows exported; call only after the file was completely written and closed. */
    public void finish(Export e) throws Exception {
        if (!e.written) throw new IllegalStateException("The export file was not written.");
        store.db.tx(() -> {
            if (e.maxChangeId > 0) store.outbox.markExported(e.maxChangeId, e.all, e.exportedAt);
            store.db.setSetting(SETTING_LAST_EXPORT, e.exportedAt);
        });
        store.audit("sync_export", "sync", e.fileName, e.changes + " changes" + (e.all ? " (all again)" : ""));
    }

    /* ---------------- import (.slspstatus) ---------------- */

    public static final class StatusEntry {
        public String licenseId;
        public String courseId;
        public String status;
        public String validUntil;
        public String reason;
        public String updatedAt;
        public long updatedMs;
    }

    /** A status file whose signature and issuer certificate were verified. */
    public static final class StatusFile {
        /** Generator name from the body, and from its certificate. */
        public String issuer;
        public String certificateName;
        public String publisherFingerprint;
        public String issuedAt;
        /** Entries inside the certificate's course scope. */
        public final List<StatusEntry> entries = new ArrayList<>();
        public int outOfScope;
        /** Entries without the required fields (skipped). */
        public int invalid;
    }

    private static final String NOT_A_STATUS_FILE = "This is not a license status file (.slspstatus).";

    /**
     * Verifies a .slspstatus file: format, issuer certificate (trusted publisher,
     * validity with clock skew), ECDSA P-256 / SHA-256 signature over the exact
     * body bytes with the certificate key, then reads the entries and sorts out
     * those outside the certificate's course scope.
     */
    public static StatusFile verifyStatus(byte[] file, List<LicenseToken.TrustedKey> trusted, long nowMs) throws UserException {
        if (file == null || file.length > MAX_STATUS_FILE_BYTES) throw new UserException(NOT_A_STATUS_FILE);
        JSONObject env;
        try {
            env = new JSONObject(Bytes.utf8(file).replace(String.valueOf((char) 0xFEFF), "").trim());
        } catch (JSONException e) {
            throw new UserException(NOT_A_STATUS_FILE);
        }
        if (!STATUS_FILE_FORMAT.equals(env.optString("format"))) throw new UserException(NOT_A_STATUS_FILE);
        if (env.optInt("formatVersion") > STATUS_FILE_VERSION) throw new UserException("This license status file was made by a newer version of the QR License Generator.");
        if (env.optInt("formatVersion") != STATUS_FILE_VERSION) throw new UserException(NOT_A_STATUS_FILE);
        if (trusted.isEmpty()) throw new UserException("No trusted course publisher yet. Import the course package and confirm its publisher first.");
        LicenseToken.IssuerCert cert = LicenseToken.IssuerCert.parse(env.optString("certificate"), trusted, nowMs, "The license status file is damaged.",
            "The license status file was not issued by a trusted license generator.");
        byte[] body;
        byte[] sig;
        try {
            body = Bytes.fromBase64(env.optString("body"));
            sig = Bytes.fromBase64(env.optString("signature"));
        } catch (IllegalArgumentException e) {
            throw new UserException("The license status file is damaged.");
        }
        if (body.length == 0 || !PauPackage.verifySignature(body, sig, cert.key))
            throw new UserException("The license status file signature is invalid. The file may have been changed.");
        JSONObject b;
        JSONArray list;
        try {
            b = new JSONObject(Bytes.utf8(body));
            list = b.getJSONArray("licenses");
        } catch (JSONException e) {
            throw new UserException("The license status file is damaged.");
        }
        StatusFile out = new StatusFile();
        out.issuer = b.optString("issuer", "");
        out.issuedAt = b.optString("issuedAt", null);
        out.certificateName = cert.name;
        out.publisherFingerprint = cert.publisherFingerprint;
        for (int i = 0; i < list.length(); i++) {
            JSONObject o = list.optJSONObject(i);
            StatusEntry e = o == null ? null : entry(o);
            if (e == null) out.invalid++;
            else if (!cert.covers(e.courseId)) out.outOfScope++;
            else out.entries.add(e);
        }
        return out;
    }

    private static StatusEntry entry(JSONObject o) {
        StatusEntry e = new StatusEntry();
        e.licenseId = o.optString("licenseId", "");
        e.courseId = o.optString("courseId", "");
        e.status = o.optString("status", "");
        e.validUntil = o.isNull("validUntil") ? null : o.optString("validUntil", null);
        e.reason = o.optString("reason", "");
        e.updatedAt = o.optString("updatedAt", "");
        Date d = LicenseToken.parseIso(e.updatedAt);
        if (e.licenseId.isEmpty() || e.licenseId.length() > 100 || e.courseId.isEmpty() || !STATUSES.contains(e.status) || d == null) return null;
        if (e.reason.length() > 500) e.reason = e.reason.substring(0, 500);
        e.updatedMs = d.getTime();
        return e;
    }

    /** What an import changed. */
    public static final class StatusSummary {
        public String issuer;
        /** Newer entries applied to licenses on this device. */
        public int applied;
        /** Entries not newer than the one already applied (ignored). */
        public int older;
        /** Entries for licenses that are not activated on this device (kept for a later activation). */
        public int unknown;
        /** Entries for courses outside the generator's certificate scope (ignored). */
        public int outOfScope;
        /** Entries with missing fields (ignored). */
        public int invalid;
        /** Licenses on this device that are now blocked, and unblocked. */
        public int blocked;
        public int unblocked;
    }

    /** Verifies and applies a status file (worker thread). */
    public StatusSummary importStatus(InputStream in) throws Exception {
        byte[] file;
        try {
            file = Bytes.readAll(in, MAX_STATUS_FILE_BYTES);
        } catch (IOException e) {
            throw new UserException("Data too large.".equals(e.getMessage()) ? NOT_A_STATUS_FILE : "The file could not be opened.");
        }
        return importStatus(file);
    }

    public StatusSummary importStatus(byte[] file) throws Exception {
        final StatusFile f = verifyStatus(file, store.library.trustedKeys(), System.currentTimeMillis());
        final StatusSummary s = new StatusSummary();
        s.issuer = f.certificateName != null && !f.certificateName.isEmpty() ? f.certificateName : f.issuer;
        s.outOfScope = f.outOfScope;
        s.invalid = f.invalid;
        final Set<String> courses = new LinkedHashSet<>();
        final String now = LicenseToken.isoNow();
        store.db.tx(() -> {
            for (StatusEntry e : f.entries) {
                ContentValues lic = store.db.row("SELECT course_id FROM licenses WHERE id = ?", e.licenseId);
                if (lic != null && !e.courseId.equals(lic.getAsString("course_id"))) {
                    s.unknown++;
                    continue;
                }
                ContentValues cur = store.db.row("SELECT status, updated_ms FROM license_status WHERE license_id = ?", e.licenseId);
                if (cur != null && e.updatedMs <= cur.getAsLong("updated_ms")) {
                    s.older++;
                    continue;
                }
                boolean wasBlocked = cur != null && statusBlocks(cur.getAsString("status"));
                store.db.exec("INSERT OR REPLACE INTO license_status (license_id, course_id, status, reason, valid_until, updated_at, updated_ms, issuer, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    e.licenseId, e.courseId, e.status, e.reason, e.validUntil, e.updatedAt, e.updatedMs, s.issuer, now);
                if (lic == null) {
                    s.unknown++;
                    continue;
                }
                s.applied++;
                if (statusBlocks(e.status) && !wasBlocked) s.blocked++;
                if (!statusBlocks(e.status) && wasBlocked) s.unblocked++;
                courses.add(e.courseId);
                store.audit("license_status", "license", e.licenseId, e.status + (e.reason.isEmpty() ? "" : ": " + e.reason));
            }
            store.db.setSetting(SETTING_LAST_STATUS, now);
        });
        // Decrypted content of a blocked course must not stay in memory.
        for (String c : courses) store.library.unload(c);
        store.audit("status_import", "sync", null, s.issuer + ": " + s.applied + " applied, " + s.older + " older, " + s.unknown + " unknown, " + s.outOfScope + " out of scope");
        if (s.applied > 0) store.activity("license", "License status updated", s.issuer);
        return s;
    }

    /** When a status file was last imported, or null. */
    public String lastStatusImportAt() {
        return store.db.setting(SETTING_LAST_STATUS);
    }

    /** The applied server status of a license (status, reason, updated_at, issuer), or null. */
    ContentValues licenseStatus(String licenseId) {
        return store.db.row("SELECT status, reason, updated_at, issuer FROM license_status WHERE license_id = ?", licenseId);
    }
}
