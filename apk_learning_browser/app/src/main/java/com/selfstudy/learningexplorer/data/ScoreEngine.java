package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.ScoreCode;
import com.selfstudy.learningexplorer.core.ScoreRules;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONObject;

import java.util.List;

/**
 * Learning score (SRS 6.3). Every student starts at 500 points the first time
 * they start learning; afterwards the score changes only through events whose
 * points come from the fixed rules, or from score codes. Events keep the
 * running balance, clamped to -100..1000, so the history explains every
 * change. At 0 or less studying is locked until a score code adds points.
 */
public final class ScoreEngine {
    private final Store store;

    ScoreEngine(Store store) {
        this.store = store;
    }

    public ScoreRules rules() {
        return store.settings().scoreRules;
    }

    /*
     * Read-then-insert is made atomic with an (exclusive, nestable) database
     * transaction instead of a Java lock: callers such as Exams.submit are
     * already inside a transaction, and a Java lock taken in a different
     * order than the database connection could deadlock two workers.
     */

    public void ensureStarted(final String studentId) {
        inTx(() -> {
            if (store.db.count("SELECT COUNT(*) FROM score_events WHERE student_id = ?", studentId) > 0) return;
            insert(studentId, 1, "initial", ScoreRules.INITIAL_SCORE, ScoreRules.INITIAL_SCORE, null, null, "Initial learning score");
        });
    }

    private void inTx(Db.Tx block) {
        try {
            store.db.tx(block);
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    public int current(String studentId) {
        String v = store.db.scalar("SELECT balance FROM score_events WHERE student_id = ? ORDER BY seq DESC LIMIT 1", studentId);
        return v == null ? ScoreRules.INITIAL_SCORE : Integer.parseInt(v);
    }

    /** Applies a change; returns the actual delta after clamping (0 when nothing changed). */
    public int apply(final String studentId, final String kind, final int delta, final String courseId, final String refId, final String description) {
        final int[] applied = {0};
        inTx(() -> {
            ensureStarted(studentId);
            if (delta == 0) return;
            ContentValues last = store.db.row("SELECT seq, balance FROM score_events WHERE student_id = ? ORDER BY seq DESC LIMIT 1", studentId);
            int balance = last.getAsInteger("balance");
            int next = rules().clamp(balance + delta);
            if (next == balance) return;
            insert(studentId, last.getAsInteger("seq") + 1, kind, next - balance, next, courseId, refId, description);
            applied[0] = next - balance;
        });
        return applied[0];
    }

    private void insert(String studentId, int seq, String kind, int delta, int balance, String courseId, String refId, String description) {
        String id = Db.newId();
        String at = LicenseToken.isoNow();
        store.db.exec("INSERT INTO score_events (id, student_id, seq, kind, delta, balance, course_id, ref_id, description, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            id, studentId, seq, kind, delta, balance, courseId, refId, description, at);
        try {
            store.outbox.record(SyncOutbox.SCORE, id, "create", new JSONObject().put("seq", seq).put("kind", kind).put("delta", delta).put("balance", balance)
                .put("courseId", courseId == null ? JSONObject.NULL : courseId).put("refId", refId == null ? JSONObject.NULL : refId).put("description", description).put("at", at), studentId);
        } catch (Exception ignored) {
            // payload is built from plain values
        }
    }

    /* ---------------- learning lock and score codes ---------------- */

    /** True while the student's learning score is 0 or less: learning and assessments are locked. */
    public boolean isBlocked(String studentId) {
        return store.integrity.cracked() || current(studentId) < ScoreCode.MIN_TO_STUDY;
    }

    /** Throws while the score is 0 or less (sections, practice, completion and new assessments). */
    public void requireCanStudy(String studentId) throws UserException {
        store.integrity.requireNotLocked();
        if (isBlocked(studentId))
            throw new UserException("Your learning score is 0 or less, so studying is locked. Give your device ID (" + store.deviceId + ") to your teacher or the license administrator and enter the score code you receive.");
    }

    /**
     * Redeems a score code from the QR License Generator for the signed-in
     * student: it must chain to a trusted publisher, name this device (and this
     * student when it names one) and not have been used before. Returns the
     * points added.
     */
    public int redeem(String text) throws UserException {
        final Student me = store.requireStudent();
        if (text == null || text.trim().isEmpty()) throw new UserException("Enter or scan the score code.");
        List<LicenseToken.TrustedKey> keys = store.library.trustedKeys();
        if (keys.isEmpty()) throw new UserException("No trusted course publisher yet. Import a course package and confirm its publisher first.");
        final ScoreCode c = ScoreCode.parse(text, keys);
        if (!c.deviceId.equalsIgnoreCase(store.deviceId)) throw new UserException("This score code is for another device (" + c.deviceId + "). This device is " + store.displayDeviceId() + ".");
        if (Integrity.UNLOCK_USER.equals(c.username)) return unlock(c, me);
        if (store.integrity.cracked())
            throw new UserException("This device is locked because Learning Explorer was modified. Only an unlock code from the license administrator for " + store.displayDeviceId() + " opens it.");
        if (c.username != null && !c.username.equalsIgnoreCase(me.username)) throw new UserException("This score code is for the student \"" + c.username + "\".");
        final int[] added = {0};
        try {
            store.db.tx(() -> {
                if (store.db.count("SELECT COUNT(*) FROM score_codes WHERE id = ?", c.id) > 0) throw new UserException("This score code was already used.");
                store.db.exec("INSERT INTO score_codes (id, student_id, points, issuer_fp, issuer_name, issued_at, redeemed_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    c.id, me.id, c.points, c.publisherFingerprint, c.issuerName == null ? "" : c.issuerName, c.issuedAt, LicenseToken.isoNow());
                added[0] = apply(me.id, "adjust", c.points, null, c.id, "Score code from " + (c.issuerName == null || c.issuerName.isEmpty() ? "license administrator" : c.issuerName) + " (+" + c.points + ")");
            });
        } catch (UserException e) {
            throw e;
        } catch (Exception e) {
            throw new UserException("The score code could not be saved.");
        }
        store.audit("redeem", "score_code", c.id, "+" + added[0]);
        store.activity("score", "Score code redeemed", "+" + added[0] + " points");
        return added[0];
    }

    /**
     * An unlock code (user "#unlock") lifts the crack lock, restores the study
     * history kept when the lock started and adds its points; it works once.
     * Returns the points added.
     */
    private int unlock(final ScoreCode c, final Student me) throws UserException {
        if (!store.integrity.cracked()) throw new UserException("This device is not locked, so the unlock code is not needed.");
        final int pts = Math.max(0, c.points);
        final int[] added = {0};
        try {
            store.db.tx(() -> {
                if (store.db.count("SELECT COUNT(*) FROM score_codes WHERE id = ?", c.id) > 0) throw new UserException("This unlock code was already used.");
                store.db.exec("INSERT INTO score_codes (id, student_id, points, issuer_fp, issuer_name, issued_at, redeemed_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    c.id, me.id, pts, c.publisherFingerprint, c.issuerName == null ? "" : c.issuerName, c.issuedAt, LicenseToken.isoNow());
                store.integrity.unlock(c.id);
                if (pts > 0)
                    added[0] = apply(me.id, "adjust", pts, null, c.id, "Unlock code from " + (c.issuerName == null || c.issuerName.isEmpty() ? "license administrator" : c.issuerName) + " (+" + pts + ")");
            });
        } catch (UserException e) {
            throw e;
        } catch (Exception e) {
            throw new UserException("The unlock code could not be saved.");
        }
        return added[0];
    }

    public List<ContentValues> events(String studentId, int limit) {
        return store.db.rows("SELECT id, seq, kind, delta, balance, course_id, ref_id, description, at FROM score_events WHERE student_id = ? ORDER BY seq DESC LIMIT " + Math.max(1, limit), studentId);
    }
}
