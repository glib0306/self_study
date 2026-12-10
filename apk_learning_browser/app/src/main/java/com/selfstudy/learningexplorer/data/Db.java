package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Local SQLite database in the app's private storage. The tables mirror the
 * Windows Learning Browser (electron/db/migrations.ts) so data means the same
 * on both, plus sync_outbox for the file-based synchronisation (SRS 7.4, see
 * {@link SyncOutbox} and {@link SyncFiles}). Secrets (content keys, face templates) are stored only
 * in protected form ({@link SecretBox}); passwords only as scrypt hashes.
 */
public final class Db extends SQLiteOpenHelper {
    private static final String NAME = "learning-explorer.db";
    private static final int VERSION = 5;

    /** Version 1, the first schema. */
    static final String[] SCHEMA = {
        "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        "CREATE TABLE students (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL, password_hash TEXT NOT NULL,"
            + " face_template TEXT, face_consent_at TEXT, failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TEXT, created_at TEXT NOT NULL, last_login_at TEXT)",
        "CREATE TABLE publishers (fingerprint TEXT PRIMARY KEY, name TEXT NOT NULL, der TEXT NOT NULL, source TEXT NOT NULL, trusted_at TEXT NOT NULL)",
        "CREATE TABLE packages (id TEXT PRIMARY KEY, course_id TEXT NOT NULL UNIQUE, course_title TEXT NOT NULL, version INTEGER NOT NULL, version_label TEXT NOT NULL,"
            + " file_path TEXT NOT NULL, file_size INTEGER NOT NULL, header_json TEXT NOT NULL, publisher_fp TEXT NOT NULL, meta_json TEXT, imported_at TEXT NOT NULL)",
        "CREATE TABLE licenses (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, package_id TEXT NOT NULL, key_id TEXT NOT NULL, token TEXT NOT NULL, license_type TEXT NOT NULL,"
            + " bind_id TEXT, issued_at TEXT NOT NULL, expires_at TEXT, activated_at TEXT NOT NULL, number_hint TEXT NOT NULL, protected_key TEXT NOT NULL,"
            + " last_verified_at TEXT, revoked INTEGER NOT NULL DEFAULT 0)",
        "CREATE INDEX idx_licenses_course ON licenses(course_id)",
        "CREATE TABLE course_state (student_id TEXT NOT NULL, course_id TEXT NOT NULL, last_section_id TEXT, last_section_title TEXT, last_chapter_title TEXT,"
            + " updated_at TEXT NOT NULL, PRIMARY KEY (student_id, course_id))",
        "CREATE TABLE section_progress (student_id TEXT NOT NULL, course_id TEXT NOT NULL, section_id TEXT NOT NULL, status TEXT NOT NULL, completed_at TEXT,"
            + " scroll REAL NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (student_id, section_id))",
        "CREATE TABLE notes (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, course_id TEXT NOT NULL, section_id TEXT NOT NULL, section_title TEXT NOT NULL,"
            + " text TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE bookmarks (student_id TEXT NOT NULL, course_id TEXT NOT NULL, section_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (student_id, section_id))",
        "CREATE TABLE practice_attempts (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, course_id TEXT NOT NULL, question_id TEXT NOT NULL, correct INTEGER NOT NULL,"
            + " fraction REAL NOT NULL, at TEXT NOT NULL)",
        "CREATE INDEX idx_practice ON practice_attempts(student_id, question_id)",
        "CREATE TABLE exam_attempts (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, course_id TEXT NOT NULL, package_id TEXT NOT NULL, assessment_id TEXT NOT NULL,"
            + " status TEXT NOT NULL, question_order TEXT NOT NULL, responses TEXT NOT NULL DEFAULT '{}', flagged TEXT NOT NULL DEFAULT '[]', current_index INTEGER NOT NULL DEFAULT 0,"
            + " started_at TEXT NOT NULL, deadline_at TEXT, submitted_at TEXT, auto_submitted INTEGER NOT NULL DEFAULT 0, score REAL, total_score REAL, percent REAL,"
            + " passed INTEGER, result_json TEXT, score_delta INTEGER)",
        "CREATE INDEX idx_attempts_student ON exam_attempts(student_id, assessment_id)",
        "CREATE TABLE score_events (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, delta INTEGER NOT NULL, balance INTEGER NOT NULL,"
            + " course_id TEXT, ref_id TEXT, description TEXT NOT NULL, at TEXT NOT NULL)",
        "CREATE UNIQUE INDEX idx_score_seq ON score_events(student_id, seq)",
        "CREATE TABLE activities (id INTEGER PRIMARY KEY AUTOINCREMENT, student_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, at TEXT NOT NULL)",
        "CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, username TEXT, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, detail TEXT)",
        "CREATE TABLE sync_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL, op TEXT NOT NULL, payload TEXT NOT NULL,"
            + " student_id TEXT, created_at TEXT NOT NULL, synced_at TEXT)",
        "CREATE INDEX idx_outbox_pending ON sync_outbox(synced_at)"
    };

    /**
     * Version 2: license status from signed .slspstatus files of the QR License
     * Generator (one row per license, the newest entry applied; see SyncFiles).
     * sync_outbox.synced_at now means "exported to a .slspsync file at".
     */
    static final String[] MIGRATION_2 = {
        "CREATE TABLE IF NOT EXISTS license_status (license_id TEXT PRIMARY KEY, course_id TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',"
            + " valid_until TEXT, updated_at TEXT NOT NULL, updated_ms INTEGER NOT NULL, issuer TEXT, applied_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_license_status_course ON license_status(course_id)"
    };

    /**
     * Version 3: learning score codes (SLSPS2 or SLSPS1) redeemed on this device; each code
     * works once (see Learning.redeemScoreCode).
     */
    static final String[] MIGRATION_3 = {
        "CREATE TABLE IF NOT EXISTS score_codes (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, points INTEGER NOT NULL, issuer_fp TEXT NOT NULL, issuer_name TEXT NOT NULL,"
            + " issued_at TEXT NOT NULL, redeemed_at TEXT NOT NULL)"
    };

    /**
     * Version 4: course lists (.pcs) of the QR License Number Generator
     * (core.CourseCatalog). A listed package is trusted, and its licenses from
     * that generator accepted, when the installed header matches header_sha256.
     */
    static final String[] MIGRATION_4 = {
        "CREATE TABLE IF NOT EXISTS catalog_courses (package_id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL, code TEXT NOT NULL, version INTEGER NOT NULL,"
            + " version_label TEXT NOT NULL, file_name TEXT NOT NULL, size INTEGER NOT NULL, header_sha256 TEXT NOT NULL, publisher_fp TEXT NOT NULL, issuer_fp TEXT NOT NULL,"
            + " issuer_name TEXT NOT NULL, price REAL, currency TEXT NOT NULL, imported_at TEXT NOT NULL)"
    };

    /**
     * Version 5: crack detection (data.Integrity). license_proof keeps the
     * signed token of every license activated here (never deleted);
     * integrity_baseline lists courses that already had study activity when
     * the check was added, so they are not judged.
     */
    static final String[] MIGRATION_5 = {
        "CREATE TABLE IF NOT EXISTS license_proof (license_id TEXT PRIMARY KEY, course_id TEXT NOT NULL, token TEXT NOT NULL, root_fp TEXT NOT NULL, recorded_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_license_proof_course ON license_proof(course_id)",
        "CREATE TABLE IF NOT EXISTS integrity_baseline (course_id TEXT PRIMARY KEY)",
        "INSERT OR IGNORE INTO license_proof (license_id, course_id, token, root_fp, recorded_at) SELECT id, course_id, token, '', activated_at FROM licenses",
        "INSERT OR IGNORE INTO integrity_baseline (course_id) SELECT course_id FROM section_progress UNION SELECT course_id FROM practice_attempts UNION SELECT course_id FROM exam_attempts"
    };

    public Db(Context context) {
        super(context, NAME, null, VERSION);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        for (String s : SCHEMA) db.execSQL(s);
        for (String s : MIGRATION_2) db.execSQL(s);
        for (String s : MIGRATION_3) db.execSQL(s);
        for (String s : MIGRATION_4) db.execSQL(s);
        for (String s : MIGRATION_5) db.execSQL(s);
    }

    /** Runs inside the upgrade transaction of SQLiteOpenHelper; only adds tables, so existing data is kept. */
    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        if (oldVersion < 2) for (String s : MIGRATION_2) db.execSQL(s);
        if (oldVersion < 3) for (String s : MIGRATION_3) db.execSQL(s);
        if (oldVersion < 4) for (String s : MIGRATION_4) db.execSQL(s);
        if (oldVersion < 5) for (String s : MIGRATION_5) db.execSQL(s);
    }

    public static String newId() {
        return UUID.randomUUID().toString();
    }

    /* ---------------- small query helpers ---------------- */

    public String scalar(String sql, String... args) {
        Cursor c = getReadableDatabase().rawQuery(sql, args);
        try {
            return c.moveToFirst() && !c.isNull(0) ? c.getString(0) : null;
        } finally {
            c.close();
        }
    }

    public long count(String sql, String... args) {
        String v = scalar(sql, args);
        return v == null ? 0 : (long) Double.parseDouble(v);
    }

    /** Rows as ContentValues (column name -> value as string, null kept). */
    public List<ContentValues> rows(String sql, String... args) {
        Cursor c = getReadableDatabase().rawQuery(sql, args);
        List<ContentValues> out = new ArrayList<>();
        try {
            while (c.moveToNext()) {
                ContentValues v = new ContentValues();
                for (int i = 0; i < c.getColumnCount(); i++) {
                    if (c.isNull(i)) v.putNull(c.getColumnName(i));
                    else v.put(c.getColumnName(i), c.getString(i));
                }
                out.add(v);
            }
        } finally {
            c.close();
        }
        return out;
    }

    public ContentValues row(String sql, String... args) {
        List<ContentValues> r = rows(sql, args);
        return r.isEmpty() ? null : r.get(0);
    }

    public void exec(String sql, Object... args) {
        getWritableDatabase().execSQL(sql, args);
    }

    public interface Tx {
        void run() throws Exception;
    }

    /** Runs the block in one transaction; any exception rolls it back and is rethrown. */
    public void tx(Tx block) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            block.run();
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    public String setting(String key) {
        return scalar("SELECT value FROM settings WHERE key = ?", key);
    }

    public void setSetting(String key, String value) {
        exec("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", key, value);
    }

    public String integrityCheck() {
        String r = scalar("PRAGMA integrity_check");
        return r == null ? "unknown" : r;
    }
}
