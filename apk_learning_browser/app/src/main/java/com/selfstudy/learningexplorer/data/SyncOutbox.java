package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.LicenseToken;

import org.json.JSONObject;

import java.util.List;

/**
 * Synchronisation outbox (SRS 7.4). The app works fully offline and there is
 * no sync server: every change the QR License Generator must learn about is
 * appended here in the same transaction as the change, and the rows are
 * handed over as a .slspsync file (Settings, Synchronization; written by
 * {@link SyncFiles}) that the administrator imports into the generator. The
 * row id is the change id, so importing the same rows twice is harmless.
 * {@code synced_at} records when a row was last written to an export file;
 * nothing is lost while a file has not been exported.
 *
 * Entities and conflict rules (QR_license_generator/shared/syncfile.ts):
 *  - student   (profile: username, display name; never password or face data)
 *              Last writer wins by updatedAt; a student id belongs to the
 *              device that first reported it.
 *  - license   (activation, deactivation; never the content key or license number)
 *              The generator is authoritative: device reports are recorded as
 *              usage and never change the license there. Revocations come back
 *              to the device in signed .slspstatus files.
 *  - progress  (section status per student and section)
 *              Monotonic merge: completed beats in_progress beats not_started;
 *              the earliest completedAt is kept.
 *  - result    (submitted assessment attempts)
 *              Immutable and keyed by attempt id: inserts only, duplicates ignored.
 *  - score     (learning-score events)
 *              Append-only and keyed by event id; the balance is that of the
 *              student's event with the highest seq.
 */
public final class SyncOutbox {
    public static final String STUDENT = "student";
    public static final String LICENSE = "license";
    public static final String PROGRESS = "progress";
    public static final String RESULT = "result";
    public static final String SCORE = "score";

    private final Db db;

    SyncOutbox(Db db) {
        this.db = db;
    }

    public void record(String entity, String entityId, String op, JSONObject payload, String studentId) {
        db.exec("INSERT INTO sync_outbox (entity, entity_id, op, payload, student_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            entity, entityId, op, payload == null ? "{}" : payload.toString(), studentId, LicenseToken.isoNow());
    }

    /** Rows not yet written to an export file. */
    public long pending() {
        return db.count("SELECT COUNT(*) FROM sync_outbox WHERE synced_at IS NULL");
    }

    public long total() {
        return db.count("SELECT COUNT(*) FROM sync_outbox");
    }

    /** Rows after {@code afterId} in id order: only those not exported yet, or all of them. */
    List<ContentValues> rows(long afterId, boolean all, int limit) {
        return db.rows("SELECT id, entity, entity_id, op, payload, student_id, created_at FROM sync_outbox WHERE id > ?" + (all ? "" : " AND synced_at IS NULL")
            + " ORDER BY id LIMIT " + Math.max(1, Math.min(500, limit)), String.valueOf(afterId));
    }

    /** Records that the rows up to {@code maxId} (the pending ones, or all) were written to a file at {@code at}. */
    void markExported(long maxId, boolean all, String at) {
        db.exec("UPDATE sync_outbox SET synced_at = ? WHERE id <= ?" + (all ? "" : " AND synced_at IS NULL"), at, maxId);
    }

    /** When rows were last written to an export file, or null. */
    public String lastSyncedAt() {
        return db.scalar("SELECT MAX(synced_at) FROM sync_outbox");
    }
}
