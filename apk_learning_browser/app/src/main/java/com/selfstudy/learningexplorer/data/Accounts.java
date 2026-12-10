package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.FaceMatch;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.Passwords;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Student identification and authentication (SRS 6.2, 7.2): password sign-in
 * with scrypt hashes and a lockout after five failures, and face sign-in with
 * consent. Same rules and messages as the Windows Learning Browser.
 */
public final class Accounts {
    private static final int MAX_FAILURES = 5;
    private static final Pattern USERNAME = Pattern.compile("^[A-Za-z0-9._-]{3,32}$");
    private static final String SELECT = "SELECT id, username, display_name, password_hash, face_template, face_consent_at, failed_attempts, locked_until, created_at, last_login_at FROM students";

    private final Store store;

    Accounts(Store store) {
        this.store = store;
    }

    private ContentValues row(String username) {
        return store.db.row(SELECT + " WHERE username = ? COLLATE NOCASE", username);
    }

    private ContentValues byId(String id) {
        return store.db.row(SELECT + " WHERE id = ?", id);
    }

    public List<Student> list() {
        List<Student> out = new ArrayList<>();
        for (ContentValues r : store.db.rows(SELECT + " ORDER BY COALESCE(last_login_at, created_at) DESC")) out.add(new Student(r));
        return out;
    }

    public Student register(String username, String displayName, String password) throws UserException {
        String u = username == null ? "" : username.trim();
        String d = displayName == null ? "" : displayName.trim();
        if (!USERNAME.matcher(u).matches()) throw new UserException("The username may contain letters, digits, dot, dash and underscore (3-32).");
        if (d.isEmpty() || d.length() > 60) throw new UserException("Enter the student name (1-60 characters).");
        Passwords.validate(password);
        if (row(u) != null) throw new UserException("This username is already registered on this device.");
        String id = Db.newId();
        String now = LicenseToken.isoNow();
        store.db.exec("INSERT INTO students (id, username, display_name, password_hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)", id, u, d, Passwords.hash(password), now, now);
        Student s = new Student(byId(id));
        store.setStudent(s);
        store.score.ensureStarted(s.id);
        store.audit("register", "student", id, u);
        store.activity("login", "Signed in", "Password");
        store.outbox.record(SyncOutbox.STUDENT, id, "create", profile(s), id);
        return s;
    }

    private static JSONObject profile(Student s) {
        try {
            return new JSONObject().put("id", s.id).put("username", s.username).put("displayName", s.displayName).put("updatedAt", LicenseToken.isoNow());
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private void checkLock(ContentValues r) throws UserException {
        String until = r.getAsString("locked_until");
        if (until == null) return;
        java.util.Date d = LicenseToken.parseIso(until);
        if (d != null && d.getTime() > System.currentTimeMillis()) {
            long secs = (d.getTime() - System.currentTimeMillis() + 999) / 1000;
            throw new UserException("Too many failed attempts. Try again in " + secs + " seconds.");
        }
    }

    private UserException fail(ContentValues r, String method) {
        int failures = r.getAsInteger("failed_attempts") + 1;
        String lockedUntil = null;
        if (failures >= MAX_FAILURES) {
            long minutes = (long) Math.min(30, Math.pow(2, failures - MAX_FAILURES));
            lockedUntil = LicenseToken.iso(System.currentTimeMillis() + minutes * 60000);
        }
        store.db.exec("UPDATE students SET failed_attempts = ?, locked_until = ? WHERE id = ?", failures, lockedUntil, r.getAsString("id"));
        store.audit("login_failed", "student", r.getAsString("id"), method);
        return new UserException("face".equals(method) ? "Face not recognised. Try again or sign in with your password." : "The username or password is incorrect.");
    }

    private Student succeed(ContentValues r, String method) {
        String id = r.getAsString("id");
        store.db.exec("UPDATE students SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?", LicenseToken.isoNow(), id);
        Student s = new Student(byId(id));
        store.setStudent(s);
        store.integrity.check();
        store.score.ensureStarted(id);
        store.audit("login", "student", id, method);
        store.activity("login", "Signed in", "face".equals(method) ? "Face recognition" : "Password");
        return s;
    }

    public Student login(String username, String password) throws UserException {
        if (username == null || password == null || password.length() > 128) throw new UserException("The username or password is incorrect.");
        ContentValues r = row(username.trim());
        if (r == null) {
            // Same work as a real check, so timing does not reveal which usernames exist.
            Passwords.verify(password, Passwords.hash("x"));
            throw new UserException("The username or password is incorrect.");
        }
        checkLock(r);
        if (!Passwords.verify(password, r.getAsString("password_hash"))) throw fail(r, "password");
        return succeed(r, "password");
    }

    private double[] template(ContentValues r) {
        String t = r.getAsString("face_template");
        if (t == null) return null;
        try {
            return FaceMatch.parse(new JSONArray(Bytes.utf8(store.secrets.unprotect(t))));
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Face sign-in. With a username the descriptor is verified against that
     * account; without one the closest enrolled account is identified,
     * provided it is clearly closer than the next one.
     */
    public Student faceLogin(String username, double[] d) throws UserException {
        Settings s = store.settings();
        if (!s.faceLoginEnabled) throw new UserException("Face sign-in is turned off in Settings.");
        double threshold = s.faceThreshold;
        if (username != null && !username.isEmpty()) {
            ContentValues r = row(username);
            if (r == null || r.getAsString("face_template") == null) throw new UserException("Face sign-in is not set up for this account.");
            checkLock(r);
            double[] t = template(r);
            if (t == null || FaceMatch.distance(t, d) > threshold) throw fail(r, "face");
            return succeed(r, "face");
        }
        ContentValues best = null;
        double bestDist = Double.MAX_VALUE;
        double second = Double.MAX_VALUE;
        for (ContentValues r : store.db.rows(SELECT + " WHERE face_template IS NOT NULL")) {
            double[] t = template(r);
            if (t == null) continue;
            double dist = FaceMatch.distance(t, d);
            if (dist < bestDist) {
                second = bestDist;
                bestDist = dist;
                best = r;
            } else if (dist < second) second = dist;
        }
        if (best == null) throw new UserException("No account on this device uses face sign-in.");
        if (bestDist > threshold || second - bestDist < FaceMatch.MARGIN) {
            store.audit("login_failed", "student", null, "face identification");
            throw new UserException("Face not recognised. Try again or sign in with your password.");
        }
        checkLock(best);
        return succeed(best, "face");
    }

    /** Enrolls the signed-in student's face from descriptor samples; consent is required. */
    public Student enrollFace(double[][] samples, boolean consent) throws UserException {
        Student me = store.requireStudent();
        if (!consent) throw new UserException("Face sign-in requires your consent.");
        double[] mean = FaceMatch.enroll(samples);
        double threshold = store.settings().faceThreshold;
        for (ContentValues o : store.db.rows(SELECT + " WHERE face_template IS NOT NULL AND id <> ?", me.id)) {
            double[] t = template(o);
            if (t != null && FaceMatch.distance(t, mean) < threshold) throw new UserException("This face is already registered for another account.");
        }
        String stored = store.secrets.protect(Bytes.utf8(FaceMatch.toJson(mean).toString()));
        store.db.exec("UPDATE students SET face_template = ?, face_consent_at = ? WHERE id = ?", stored, LicenseToken.isoNow(), me.id);
        store.audit("face_enroll", "student", me.id, samples.length + " samples");
        return refresh();
    }

    /** Deletes the face template (withdraws consent). */
    public Student removeFace() throws UserException {
        Student me = store.requireStudent();
        store.db.exec("UPDATE students SET face_template = NULL, face_consent_at = NULL WHERE id = ?", me.id);
        store.audit("face_remove", "student", me.id, null);
        return refresh();
    }

    public void changePassword(String current, String next) throws UserException {
        Student me = store.requireStudent();
        ContentValues r = byId(me.id);
        if (current == null || !Passwords.verify(current, r.getAsString("password_hash"))) throw new UserException("The current password is incorrect.");
        Passwords.validate(next);
        store.db.exec("UPDATE students SET password_hash = ? WHERE id = ?", Passwords.hash(next), me.id);
        store.audit("password_change", "student", me.id, null);
    }

    public Student updateProfile(String displayName) throws UserException {
        Student me = store.requireStudent();
        String d = displayName == null ? "" : displayName.trim();
        if (d.isEmpty() || d.length() > 60) throw new UserException("Enter the student name (1-60 characters).");
        store.db.exec("UPDATE students SET display_name = ? WHERE id = ?", d, me.id);
        Student s = refresh();
        store.outbox.record(SyncOutbox.STUDENT, s.id, "update", profile(s), s.id);
        return s;
    }

    /** Deletes the signed-in account and all of its learning data on this device. */
    public void deleteAccount(String password) throws Exception {
        final Student me = store.requireStudent();
        ContentValues r = byId(me.id);
        if (password == null || !Passwords.verify(password, r.getAsString("password_hash"))) throw new UserException("The password is incorrect.");
        store.db.tx(() -> {
            String[] tables = {"course_state", "section_progress", "notes", "bookmarks", "practice_attempts", "exam_attempts", "score_events", "activities"};
            for (String t : tables) store.db.exec("DELETE FROM " + t + " WHERE student_id = ?", me.id);
            store.db.exec("DELETE FROM students WHERE id = ?", me.id);
        });
        store.audit("delete", "student", me.id, me.username);
        store.outbox.record(SyncOutbox.STUDENT, me.id, "delete", null, me.id);
        store.setStudent(null);
        store.library.lockAll();
    }

    public void logout() {
        Student s = store.student();
        if (s != null) store.audit("logout", "student", s.id, null);
        store.setStudent(null);
        store.library.lockAll();
    }

    Student refresh() throws UserException {
        Student me = store.requireStudent();
        Student s = new Student(byId(me.id));
        store.setStudent(s);
        return s;
    }
}
