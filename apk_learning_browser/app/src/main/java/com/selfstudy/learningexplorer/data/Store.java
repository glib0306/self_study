package com.selfstudy.learningexplorer.data;

import android.annotation.SuppressLint;
import android.content.Context;
import android.os.Build;
import android.provider.Settings.Secure;

import com.selfstudy.learningexplorer.core.AesGcm;
import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.DeviceId;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;

import java.io.File;

/**
 * Application-wide state and services: the database, protected storage, the
 * device identifier and the signed-in student. Created once by the
 * Application class; screens reach it with {@link #get(Context)}.
 */
public final class Store {
    private static Store instance;

    public final Context context;
    public final Db db;
    public final SecretBox secrets;
    public final String deviceId;
    public final File coursesDir;
    public final SyncOutbox outbox;
    public final Accounts accounts;
    public final ScoreEngine score;
    public final Integrity integrity;
    public final Library library;
    public final Licenses licenses;
    public final Learning learning;
    public final Exams exams;
    public final Reports reports;
    public final SyncFiles sync;
    private Settings settings;
    private volatile Student student;

    public static synchronized Store get(Context context) {
        if (instance == null) instance = new Store(context.getApplicationContext());
        return instance;
    }

    /** Unit tests only: forgets the instance so the next {@link #get} reopens the database. */
    public static synchronized void resetForTests() {
        if (instance != null) instance.db.close();
        instance = null;
    }

    private Store(Context context) {
        this.context = context;
        AesGcm.usePlatform = Build.VERSION.SDK_INT >= 19;
        db = new Db(context);
        secrets = new SecretBox(context);
        deviceId = readDeviceId(context);
        coursesDir = new File(context.getFilesDir(), "courses");
        if (!coursesDir.isDirectory()) coursesDir.mkdirs();
        outbox = new SyncOutbox(db);
        settings = Settings.fromJson(db.setting("settings"));
        accounts = new Accounts(this);
        score = new ScoreEngine(this);
        integrity = new Integrity(this);
        library = new Library(this);
        licenses = new Licenses(this);
        library.setKeys(licenses);
        learning = new Learning(this);
        exams = new Exams(this);
        reports = new Reports(this);
        sync = new SyncFiles(this);
    }

    /**
     * "HW-" + 12 hex digits from ANDROID_ID (per signing key and user on 8.0+),
     * or from a random seed kept in private storage if ANDROID_ID is missing.
     */
    @SuppressLint("HardwareIds")
    private String readDeviceId(Context c) {
        String stored = db.setting("deviceSeed");
        if (stored == null) {
            String androidId = Secure.getString(c.getContentResolver(), Secure.ANDROID_ID);
            // 9774d56d682e549c is the well-known shared ID of some Android 2.x devices.
            stored = androidId != null && androidId.length() >= 8 && !"9774d56d682e549c".equals(androidId) ? androidId : Bytes.hex(Bytes.random(16));
            db.setSetting("deviceSeed", stored);
        }
        return DeviceId.fromSeed(stored);
    }

    /** The device ID to show and send: HX-... once this Learning Explorer is known to be cracked (see {@link Integrity}). */
    public String displayDeviceId() {
        return integrity.displayDeviceId();
    }

    /* ---------------- session ---------------- */

    public Student student() {
        return student;
    }

    public Student requireStudent() throws UserException {
        Student s = student;
        if (s == null) throw new UserException("Please sign in first.");
        return s;
    }

    void setStudent(Student s) {
        student = s;
    }

    /* ---------------- settings ---------------- */

    public synchronized Settings settings() {
        return settings.copy();
    }

    public void saveSettings(Settings s) {
        Settings copy = s.copy();
        // Written without holding this object's lock: code inside a database transaction reads settings()
        // (score rules), so waiting for the database while holding the lock could deadlock.
        db.setSetting("settings", copy.toJson().toString());
        synchronized (this) {
            settings = copy;
        }
    }

    /* ---------------- audit and activity ---------------- */

    public void audit(String action, String entityType, String entityId, String detail) {
        Student s = student;
        db.exec("INSERT INTO audit_log (at, username, action, entity_type, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)",
            LicenseToken.isoNow(), s == null ? null : s.username, action, entityType, entityId, detail == null ? "" : detail);
    }

    public void activity(String kind, String title, String detail) {
        Student s = student;
        db.exec("INSERT INTO activities (student_id, kind, title, detail, at) VALUES (?, ?, ?, ?, ?)",
            s == null ? null : s.id, kind, title, detail == null ? "" : detail, LicenseToken.isoNow());
    }
}
