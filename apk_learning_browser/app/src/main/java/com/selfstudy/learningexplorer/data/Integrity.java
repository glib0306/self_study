package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;

import com.selfstudy.learningexplorer.BuildConfig;
import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.LicenseToken;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Detection of a cracked (modified) Learning Explorer, the same rules as the
 * Windows app (electron/services/integrity.ts).
 *
 * Every license this device activates is kept as proof (license_proof, the
 * signed token, never deleted). A course with study activity but no signed
 * license on record was opened without a real license QR code; a stored
 * license whose columns differ from its signed token means the database was
 * edited; an APK signed by another key than the one this build was made with
 * was repackaged. Courses that already had activity when the check was added
 * (integrity_baseline) are not judged.
 *
 * When detected (user decision 2026-12-10) the study history of every student
 * is reset, learning is locked and the device shows its ID as HX-... instead
 * of HW-..., which the QR License Number Generator refuses. The results file
 * for the teacher reports the state. Only an unlock code from the generator
 * (a score code for this device with the reserved user "#unlock") lifts it.
 * The reset history is kept as a hidden copy (setting deviceIntegrityBackup);
 * the unlock code restores it and adds its points (unlock codes are sold at
 * 100 points per 1 USD).
 * The state is kept in the database and in a file beside it.
 */
public final class Integrity {
    /** User field of an unlock code: no username can contain "#". */
    public static final String UNLOCK_USER = "#unlock";
    private static final String SETTING = "deviceIntegrity";
    private static final String BACKUP = "deviceIntegrityBackup";
    /** Study tables reset on a crack, in the order they are restored. */
    private static final String[] STUDY_TABLES = {"course_state", "section_progress", "notes", "bookmarks", "practice_attempts", "exam_attempts", "score_events"};
    private static final String LOCK_FILE = "device-lock.json";

    public static final class State {
        public boolean cracked;
        public String detectedAt;
        public List<String> reasons = new ArrayList<>();

        JSONObject toJson() throws Exception {
            JSONArray r = new JSONArray();
            for (String s : reasons) r.put(s);
            return new JSONObject().put("cracked", cracked).put("detectedAt", detectedAt == null ? JSONObject.NULL : detectedAt).put("reasons", r);
        }

        static State parse(String text) {
            State s = new State();
            if (text == null || text.isEmpty()) return s;
            try {
                JSONObject o = new JSONObject(text);
                s.cracked = o.optBoolean("cracked");
                s.detectedAt = o.isNull("detectedAt") ? null : o.optString("detectedAt", null);
                JSONArray r = o.optJSONArray("reasons");
                for (int i = 0; r != null && i < r.length(); i++) s.reasons.add(r.optString(i));
            } catch (Exception ignored) {
                // unreadable = not cracked
            }
            return s;
        }
    }

    private final Store store;

    Integrity(Store store) {
        this.store = store;
    }

    private File lockFile() {
        return new File(store.context.getFilesDir(), LOCK_FILE);
    }

    public State state() {
        State s = State.parse(store.db.setting(SETTING));
        if (s.cracked) return s;
        // The database may have been replaced by an older copy: the file beside it still knows.
        File f = lockFile();
        if (f.isFile()) {
            State fs = State.parse(readFile(f));
            if (fs.cracked) {
                save(fs);
                return fs;
            }
        }
        return new State();
    }

    public boolean cracked() {
        return state().cracked;
    }

    /** HX-... form of an HW-... device ID. */
    public static String crackedId(String deviceId) {
        return deviceId.replaceFirst("^(?i)HW-", "HX-");
    }

    /** The device ID to show and report: HX-... once the device is known to be cracked. */
    public String displayDeviceId() {
        return cracked() ? crackedId(store.deviceId) : store.deviceId;
    }

    public void requireNotLocked() throws com.selfstudy.learningexplorer.core.UserException {
        if (cracked())
            throw new com.selfstudy.learningexplorer.core.UserException("This device is locked because Learning Explorer was modified. Give the device ID " + displayDeviceId()
                + " to the license administrator and enter the unlock code you receive.");
    }

    private void save(State s) {
        try {
            store.db.setSetting(SETTING, s.toJson().toString());
        } catch (Exception ignored) {
            // plain values
        }
    }

    /** Remembers the signed license that unlocked a course (called inside the activation transaction). */
    void recordProof(String courseId, String licenseId, String token, String rootFingerprint) {
        store.db.exec("INSERT OR REPLACE INTO license_proof (license_id, course_id, token, root_fp, recorded_at) VALUES (?, ?, ?, ?, ?)",
            licenseId, courseId, token, rootFingerprint == null ? "" : rootFingerprint, LicenseToken.isoNow());
    }

    /** Reasons this device looks cracked (empty when nothing is wrong). */
    public List<String> findEvidence() {
        List<String> reasons = new ArrayList<>();
        String signer = apkSignerProblem();
        if (signer != null) reasons.add(signer);
        List<ContentValues> studied = store.db.rows("SELECT course_id AS c FROM section_progress WHERE status <> ? UNION SELECT course_id FROM practice_attempts UNION SELECT course_id FROM exam_attempts",
            Learning.NOT_STARTED);
        List<LicenseToken.TrustedKey> trusted = store.library.trustedKeys();
        Set<String> trustedFps = new HashSet<>();
        for (LicenseToken.TrustedKey k : trusted) trustedFps.add(k.fingerprint);
        for (ContentValues row : studied) {
            String c = row.getAsString("c");
            if (c == null || store.db.count("SELECT COUNT(*) FROM integrity_baseline WHERE course_id = ?", c) > 0) continue;
            Library.Pkg p = store.library.find(c);
            String title = p == null ? c : p.title;
            List<ContentValues> proofs = store.db.rows("SELECT token, root_fp FROM license_proof WHERE course_id = ?", c);
            if (proofs.isEmpty()) {
                reasons.add("Course \"" + title + "\" was studied without an activated license.");
                continue;
            }
            // A proof whose signer is still trusted must verify; one from a key removed later is not judged.
            boolean judged = false;
            boolean genuine = false;
            for (ContentValues pr : proofs) {
                if (!trustedFps.contains(pr.getAsString("root_fp"))) continue;
                judged = true;
                try {
                    if (c.equals(LicenseToken.parse(pr.getAsString("token"), trusted).courseId)) genuine = true;
                } catch (Exception ignored) {
                    // forged or damaged
                }
            }
            if (judged && !genuine) reasons.add("The license record of course \"" + title + "\" is forged.");
        }
        for (String t : store.licenses.tamperedCourses()) reasons.add("The stored license of course \"" + t + "\" was modified.");
        return reasons;
    }

    /**
     * The APK must be signed with the certificate this build was made for
     * (BuildConfig.SIGNER_SHA256, computed from the keystore at build time);
     * a repackaged (modified) APK carries another signature. Null when fine
     * or when it cannot be told (unit tests, builds without the value).
     */
    String apkSignerProblem() {
        String expected = BuildConfig.SIGNER_SHA256;
        if (expected == null || expected.isEmpty()) return null;
        try {
            @SuppressWarnings("deprecation")
            PackageInfo info = store.context.getPackageManager().getPackageInfo(store.context.getPackageName(), PackageManager.GET_SIGNATURES);
            Signature[] sigs = info.signatures;
            if (sigs == null || sigs.length == 0) return null;
            for (Signature s : sigs)
                if (expected.equalsIgnoreCase(Bytes.sha256Hex(s.toByteArray()))) return null;
            return "The app was repackaged: it is not signed by the publisher (signer " + Bytes.sha256Hex(sigs[0].toByteArray()).substring(0, 16).toUpperCase(Locale.ROOT) + "...).";
        } catch (Exception e) {
            return null;
        }
    }

    /** Runs the checks; on evidence, marks the device cracked, resets every student's history and locks learning. */
    public synchronized State check() {
        State current = state();
        if (current.cracked) return current;
        List<String> reasons = findEvidence();
        if (reasons.isEmpty()) return current;
        final State s = new State();
        s.cracked = true;
        s.detectedAt = LicenseToken.isoNow();
        s.reasons = reasons;
        try {
            store.db.tx(() -> {
                save(s);
                backupStudy();
                for (int i = STUDY_TABLES.length - 1; i >= 0; i--) store.db.exec("DELETE FROM " + STUDY_TABLES[i]);
                store.db.exec("DELETE FROM integrity_baseline");
            });
        } catch (Exception e) {
            save(s);
        }
        try (FileOutputStream out = new FileOutputStream(lockFile())) {
            out.write(Bytes.utf8(s.toJson().toString()));
        } catch (Exception ignored) {
            // the database setting still holds the state
        }
        store.library.lockAll();
        StringBuilder detail = new StringBuilder();
        for (String r : reasons) detail.append(detail.length() == 0 ? "" : " | ").append(r);
        store.audit("cracked", "device", crackedId(store.deviceId), detail.toString());
        store.activity("security", "Device locked", "Learning Explorer was modified: study history reset");
        return s;
    }

    /** Keeps a hidden copy of the study history before a crack resets it. */
    private void backupStudy() throws Exception {
        JSONObject tables = new JSONObject();
        for (String t : STUDY_TABLES) {
            JSONArray rows = new JSONArray();
            for (ContentValues r : store.db.rows("SELECT * FROM " + t)) {
                JSONObject o = new JSONObject();
                for (String k : r.keySet()) o.put(k, r.get(k) == null ? JSONObject.NULL : r.getAsString(k));
                rows.put(o);
            }
            tables.put(t, rows);
        }
        store.db.setSetting(BACKUP, new JSONObject().put("savedAt", LicenseToken.isoNow()).put("tables", tables).toString());
    }

    /** True while a hidden copy of the history reset on a crack is kept. */
    public boolean hasBackup() {
        return store.db.setting(BACKUP) != null;
    }

    /**
     * Puts back the study history reset on a crack (replacing what was
     * recorded while locked); rows whose student or course is gone are
     * skipped. Returns the number of rows restored.
     */
    private int restoreStudy() throws Exception {
        String raw = store.db.setting(BACKUP);
        if (raw == null) return 0;
        JSONObject tables = new JSONObject(raw).optJSONObject("tables");
        if (tables == null) return 0;
        int restored = 0;
        for (int i = STUDY_TABLES.length - 1; i >= 0; i--) store.db.exec("DELETE FROM " + STUDY_TABLES[i]);
        for (String t : STUDY_TABLES) {
            JSONArray rows = tables.optJSONArray(t);
            if (rows == null) continue;
            for (int i = 0; i < rows.length(); i++) {
                JSONObject o = rows.getJSONObject(i);
                List<String> cols = new ArrayList<>();
                List<Object> vals = new ArrayList<>();
                java.util.Iterator<String> it = o.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    if (!k.matches("[A-Za-z_][A-Za-z0-9_]*")) continue;
                    cols.add(k);
                    vals.add(o.isNull(k) ? null : o.getString(k));
                }
                if (cols.isEmpty()) continue;
                StringBuilder q = new StringBuilder();
                for (int j = 0; j < cols.size(); j++) q.append(j == 0 ? "?" : ", ?");
                try {
                    store.db.exec("INSERT OR REPLACE INTO " + t + " (" + android.text.TextUtils.join(", ", cols) + ") VALUES (" + q + ")", vals.toArray());
                    restored++;
                } catch (Exception ignored) {
                    // student or course removed meanwhile
                }
            }
        }
        // Restored courses are the starting point again: they are not judged a second time.
        store.db.exec("INSERT OR IGNORE INTO integrity_baseline (course_id) SELECT course_id FROM section_progress UNION SELECT course_id FROM practice_attempts UNION SELECT course_id FROM exam_attempts");
        store.db.exec("DELETE FROM settings WHERE key = ?", BACKUP);
        return restored;
    }

    /** Lifts the lock and restores the study history (after a valid unlock code from the generator). Returns the rows restored. */
    int unlock(String codeId) throws Exception {
        final int[] restored = {0};
        store.db.tx(() -> restored[0] = restoreStudy());
        store.db.exec("DELETE FROM settings WHERE key = ?", SETTING);
        File f = lockFile();
        if (f.isFile() && !f.delete()) f.deleteOnExit();
        store.audit("unlock", "device", codeId, "unlock code from the license administrator; " + restored[0] + " history rows restored");
        store.activity("security", "Device unlocked", "Unlock code from the license administrator: study history restored");
        return restored[0];
    }

    /** The device section of the results file for the teacher. */
    public JSONObject deviceReport(State s) throws Exception {
        JSONArray students = new JSONArray();
        for (ContentValues r : store.db.rows("SELECT username FROM students ORDER BY username")) students.put(r.getAsString("username"));
        JSONArray reasons = new JSONArray();
        for (String r : s.reasons) reasons.put(r);
        return new JSONObject().put("machineId", displayDeviceId()).put("cracked", s.cracked).put("detectedAt", s.detectedAt == null ? JSONObject.NULL : s.detectedAt)
            .put("reasons", reasons).put("students", students);
    }

    private static String readFile(File f) {
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) Math.min(f.length(), 64 * 1024)];
            int n = 0;
            while (n < b.length) {
                int r = in.read(b, n, b.length - n);
                if (r < 0) break;
                n += r;
            }
            return Bytes.utf8(java.util.Arrays.copyOf(b, n));
        } catch (Exception e) {
            return null;
        }
    }
}
