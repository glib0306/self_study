package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.ScoreRules;

import org.json.JSONObject;

import java.util.List;

/**
 * Learning score (SRS 6.3). Every student starts at 500 points the first time
 * they start learning; afterwards the score changes only through events whose
 * points come from the configurable rules. Events keep the running balance,
 * clamped to the configured range, so the history explains every change.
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

    public List<ContentValues> events(String studentId, int limit) {
        return store.db.rows("SELECT id, seq, kind, delta, balance, course_id, ref_id, description, at FROM score_events WHERE student_id = ? ORDER BY seq DESC LIMIT " + Math.max(1, limit), studentId);
    }
}
