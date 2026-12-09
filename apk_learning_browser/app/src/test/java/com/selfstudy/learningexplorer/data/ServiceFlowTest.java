package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;
import android.content.Context;

import androidx.test.core.app.ApplicationProvider;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.ScoreRules;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.URL;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * End-to-end test of the data layer on a simulated Android device
 * (Robolectric, Android 4.2: no app keystore, software AES-GCM): the student
 * journey of SRS 6/7 with packages and licenses produced by the Windows
 * Learning Browser's code (tools/make-test-fixtures.js).
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 17, manifest = Config.NONE, application = android.app.Application.class)
public class ServiceFlowTest {
    private Context context;
    private Store store;
    private JSONObject lic;
    private JSONObject expected;

    private static File fixture(String name) throws Exception {
        URL u = ServiceFlowTest.class.getClassLoader().getResource("fixtures/" + name);
        assertNotNull("missing fixture " + name, u);
        return new File(u.toURI());
    }

    private static JSONObject json(String name) throws Exception {
        try (InputStream in = new FileInputStream(fixture(name))) {
            return new JSONObject(Bytes.utf8(Bytes.readAll(in, 1 << 24)));
        }
    }

    private Library.ImportResult importFile(String name) throws Exception {
        File f = fixture(name);
        try (InputStream in = new FileInputStream(f)) {
            return store.library.importStream(in, f.length(), null);
        }
    }

    private static String failure(Callable c) {
        try {
            c.call();
        } catch (UserException e) {
            return e.getMessage();
        } catch (Exception e) {
            throw new AssertionError("unexpected " + e, e);
        }
        fail("was accepted");
        return null;
    }

    private interface Callable {
        void call() throws Exception;
    }

    @Before
    public void setUp() throws Exception {
        context = ApplicationProvider.getApplicationContext();
        lic = json("licenses.json");
        expected = json("course-expected.json");
        // The licenses in the fixtures are bound to the device ID derived from this seed.
        Db db = new Db(context);
        db.setSetting("deviceSeed", lic.getString("deviceSeed"));
        db.close();
        Store.resetForTests();
        store = Store.get(context);
        assertEquals(lic.getString("machineId"), store.deviceId);
    }

    /** Converts the fixture's renderer-form answers into scorer form. */
    private JSONObject scorerResponses(JSONObject src) throws Exception {
        JSONObject out = new JSONObject();
        for (Iterator<String> it = src.keys(); it.hasNext(); ) {
            String id = it.next();
            JSONObject r = src.getJSONObject(id);
            if ("matching".equals(r.getString("type")) && r.has("pairs")) {
                JSONObject m = new JSONObject();
                JSONArray pairs = r.getJSONArray("pairs");
                for (int i = 0; i < pairs.length(); i++) m.put(pairs.getJSONArray(i).getString(0), pairs.getJSONArray(i).getString(0));
                out.put(id, new JSONObject().put("type", "matching").put("matches", m));
            } else out.put(id, r);
        }
        return out;
    }

    @Test
    public void studentJourney() throws Exception {
        // Registration: initial learning score of 500 (SRS 6.3).
        Student s = store.accounts.register("student1", "Alex Student", "Learn12345");
        assertEquals(500, store.score.current(s.id));
        assertTrue(failure(() -> store.accounts.register("student1", "Again", "Learn12345")).contains("already"));
        assertTrue(failure(() -> store.accounts.register("xyz2", "X", "abc")).contains("6-128"));
        store.accounts.logout();
        assertTrue(failure(() -> store.accounts.login("student1", "Wrong12345")).contains("incorrect"));
        assertEquals(s.id, store.accounts.login("student1", "Learn12345").id);

        // Import: tampered package rejected; publisher must be confirmed; no license, no access.
        assertTrue(failure(() -> importFile("tampered.pau")).startsWith("Integrity check failed"));
        Library.ImportResult r = importFile("course.pau");
        String courseId = expected.getString("courseId");
        assertEquals(courseId, r.courseId);
        assertNotNull("publisher must be confirmed first", r.untrustedFingerprint);
        assertTrue(failure(() -> store.library.load(courseId)).contains("not trusted"));
        store.library.trustPackagePublisher(courseId);
        assertTrue(failure(() -> store.library.load(courseId)).contains("not authorized"));
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM sync_outbox WHERE entity = 'license'"));

        // License verification (SRS 6.5): wrong device, expired, wrong number, other publisher are rejected.
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("otherMachine").getString("token"), lic.getJSONObject("otherMachine").getString("number"))).contains("another device"));
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("expired").getString("token"), lic.getJSONObject("expired").getString("number"))).contains("expired"));
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("good").getString("token"), "PY-0000-0000-0000-0000")).contains("does not match"));
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("otherPublisher").getString("token"), lic.getJSONObject("otherPublisher").getString("number"))).contains("untrusted publisher"));
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("delegatedExpiredCert").getString("token"), lic.getJSONObject("delegatedExpiredCert").getString("number"))).contains("expired"));
        // A license from the QR License Number Generator (SLSP2) also activates; then the publisher-signed one.
        assertEquals(LicenseToken.ACTIVE, store.licenses.activate(lic.getJSONObject("delegated").getString("token"), lic.getJSONObject("delegated").getString("number")).state);
        store.licenses.remove(store.licenses.status(courseId).id);
        Licenses.Info info = store.licenses.activate(lic.getJSONObject("good").getString("token"), lic.getJSONObject("good").getString("number"));
        assertEquals(LicenseToken.ACTIVE, info.state);
        assertTrue(info.boundToThisDevice);
        assertEquals("****-****-****-5N6R", info.maskedNumber);
        // The content key and license number are not stored in plain form.
        String rows = store.db.rows("SELECT * FROM licenses").toString();
        assertFalse(rows.contains(lic.getString("cekHex")));
        assertFalse(rows.contains("PY-7K2Q-9M4D-3X8B-5N6R"));

        // Learning: outline, completion (+5 once), practice (+2 first time only, -1 wrong).
        JSONObject doc = store.library.load(courseId);
        List<Learning.SectionRef> flat = Learning.flatSections(doc);
        assertEquals(6, flat.size());
        String first = flat.get(0).section.getString("id");
        store.learning.open(courseId, first);
        assertEquals(5, store.learning.complete(courseId, first));
        assertEquals(0, store.learning.complete(courseId, first));
        assertEquals(505, store.score.current(s.id));
        JSONArray qs = flat.get(0).section.getJSONArray("questions");
        JSONObject answers = scorerResponses(expected.getJSONObject("answers"));
        JSONObject wrong = scorerResponses(expected.getJSONObject("wrong"));
        Learning.PracticeOutcome p1 = store.learning.practiceCheck(courseId, qs.getJSONObject(0).getString("id"), answers.getJSONObject(qs.getJSONObject(0).getString("id")));
        assertTrue(p1.correct);
        assertEquals(2, p1.scoreDelta);
        assertEquals(0, store.learning.practiceCheck(courseId, qs.getJSONObject(0).getString("id"), answers.getJSONObject(qs.getJSONObject(0).getString("id"))).scoreDelta);
        Learning.PracticeOutcome p3 = store.learning.practiceCheck(courseId, qs.getJSONObject(1).getString("id"), wrong.getJSONObject(qs.getJSONObject(1).getString("id")));
        assertFalse(p3.correct);
        assertEquals(-1, p3.scoreDelta);
        assertEquals(506, store.score.current(s.id));
        store.learning.addNote(courseId, first, "Variables", "Strings are immutable.");
        assertEquals(1, store.learning.notes(courseId, first).size());
        assertTrue(store.learning.toggleBookmark(courseId, first));
        // Encrypted assets decrypt to the original bytes.
        JSONObject assets = expected.getJSONObject("assets");
        for (Iterator<String> it = assets.keys(); it.hasNext(); ) {
            String id = it.next();
            assertEquals(assets.getString(id), Bytes.sha256Hex(store.library.asset(courseId, id)));
        }

        // Examination: all correct, scored by the shared rules; second submit changes nothing.
        List<Exams.Summary> list = store.exams.list(null);
        assertEquals(1, list.size());
        Exams.Attempt at = store.exams.start(courseId, expected.getString("assessmentId"));
        assertEquals(6, at.questions.size());
        assertNotNull(at.deadlineAt);
        assertTrue(store.exams.save(at.id, answers, new JSONArray(), 2));
        assertEquals(at.id, store.exams.start(courseId, expected.getString("assessmentId")).id);
        int before = store.score.current(s.id);
        Exams.Result res = store.exams.submit(at.id, answers, false);
        assertEquals(100, res.percent, 1e-9);
        assertTrue(res.passed);
        assertEquals(6, res.correctCount);
        int points = store.score.rules().examPoints(100, true, 60);
        assertEquals(points, store.score.current(s.id) - before);
        assertEquals(points, res.scoreDelta);
        store.exams.submit(at.id, wrong, false);
        assertEquals(100, store.exams.result(at.id).percent, 1e-9);

        // An expired attempt is submitted automatically with the saved (wrong) answers.
        Exams.Attempt at2 = store.exams.start(courseId, expected.getString("assessmentId"));
        store.exams.save(at2.id, wrong, new JSONArray(), 0);
        store.db.exec("UPDATE exam_attempts SET deadline_at = ? WHERE id = ?", LicenseToken.iso(System.currentTimeMillis() - 600000), at2.id);
        assertEquals("submitted", store.exams.view(at2.id).status);
        Exams.Result r2 = store.exams.result(at2.id);
        assertTrue(r2.autoSubmitted);
        assertFalse(r2.passed);
        assertEquals("first attempt only", 0, r2.scoreDelta);

        // Result file for the teacher (slsp-results format).
        JSONObject export = store.exams.exportResults();
        assertEquals("slsp-results", export.getString("format"));
        assertEquals(1, export.getInt("formatVersion"));
        assertEquals(2, export.getJSONArray("results").length());
        // Oldest first: the auto-submitted attempt is dated at its deadline, before the first submission.
        JSONObject rec = export.getJSONArray("results").getJSONObject(1);
        assertEquals(store.deviceId + ":student1", rec.getString("studentId"));
        assertEquals(100, rec.getDouble("percent"), 1e-9);
        assertEquals(0, export.getJSONArray("results").getJSONObject(0).getDouble("percent"), 1e-9);
        assertTrue(rec.getJSONObject("questionFractions").length() == 6);

        // Reports.
        Reports.Dashboard d = store.reports.dashboard();
        assertEquals(1, d.courses);
        assertEquals(2, d.assessments);
        assertEquals(store.score.current(s.id), d.score);
        Reports.Overview o = store.reports.overview();
        assertEquals(50.0, o.passRate, 1e-9);
        assertFalse(o.abilities.isEmpty());
        assertTrue(o.trend.size() >= 2);

        // Tampering with the stored license record is detected.
        store.db.exec("UPDATE licenses SET bind_id = 'HW-111111111111'");
        store.library.lockAll();
        assertTrue(store.licenses.status(courseId).reason.contains("does not match its signed token"));
        assertTrue(failure(() -> store.library.load(courseId)).contains("Access denied"));
        store.db.exec("UPDATE licenses SET bind_id = ?", store.deviceId);
        store.library.load(courseId);

        // Update: version 1.1.0 replaces 1.0.0; the old license no longer opens it; a new one does; progress is kept.
        Library.ImportResult up = importFile("course-v2.pau");
        assertTrue(up.replaced);
        assertNull(up.untrustedFingerprint);
        assertTrue(failure(() -> store.library.load(courseId)).contains("another version"));
        assertTrue(failure(() -> importFile("course.pau")).contains("newer version"));
        store.licenses.activate(lic.getJSONObject("forV2").getString("token"), lic.getJSONObject("forV2").getString("number"));
        store.library.load(courseId);
        assertEquals("completed", store.learning.statuses(courseId).get(first));
        List<Reports.CourseSummary> courses = store.reports.courses();
        assertEquals("1.1.0", courses.get(0).versionLabel);

        // Score rules are validated and apply to later events.
        Settings st = store.settings();
        try {
            ScoreRules.validate(new JSONObject().put("minScore", 900).put("maxScore", 100), st.scoreRules);
            fail("invalid rules accepted");
        } catch (UserException expectedError) {
            // ok
        }
        st.scoreRules = ScoreRules.validate(new JSONObject().put("sectionCompleted", 7), st.scoreRules);
        store.saveSettings(st);
        String second = flat.get(1).section.getString("id");
        assertEquals(7, store.learning.complete(courseId, second));

        // Sync outbox recorded every kind of change while offline (SRS 7.4).
        for (String e : new String[] {SyncOutbox.STUDENT, SyncOutbox.LICENSE, SyncOutbox.PROGRESS, SyncOutbox.RESULT, SyncOutbox.SCORE})
            assertTrue(e, store.db.count("SELECT COUNT(*) FROM sync_outbox WHERE entity = ?", e) > 0);
        assertFalse(store.db.rows("SELECT payload FROM sync_outbox").toString().contains("Learn12345"));

        // Integrity of the local database.
        assertEquals("ok", store.db.integrityCheck());
    }

    @Test
    public void qrOnlyLicenseActivatesWithoutNumber() throws Exception {
        store.accounts.register("student1", "Alex Student", "Learn12345");
        importFile("course.pau");
        String courseId = expected.getString("courseId");
        store.library.trustPackagePublisher(courseId);
        // An older (version 1) license still needs its number; inspect tells the screen to ask for it.
        assertTrue(store.licenses.inspect(lic.getJSONObject("good").getString("token")).needsNumber);
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("good").getString("token"), "")).contains("needs its license number"));
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("good").getString("token"), null)).contains("needs its license number"));
        // Version 2: the QR code alone (SLSP1 and SLSP2).
        assertFalse(store.licenses.inspect(lic.getJSONObject("qrOnly").getString("token")).needsNumber);
        Licenses.Info info = store.licenses.activate(lic.getJSONObject("qrOnly").getString("token"), null);
        assertEquals(LicenseToken.ACTIVE, info.state);
        assertNull(info.maskedNumber);
        assertNotNull(store.library.load(courseId));
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("qrOnlyOtherMachine").getString("token"), null)).contains("another device"));
        store.licenses.remove(info.id);
        store.library.lockAll();
        assertEquals(LicenseToken.ACTIVE, store.licenses.activate(lic.getJSONObject("qrOnlyDelegated").getString("token"), "").state);
        store.library.load(courseId);
        // The fixed QR-only secret is not stored as a license number.
        assertFalse(store.db.rows("SELECT * FROM licenses").toString().contains("SLSP-QR-ONLY-V2"));
    }

    @Test
    public void lockoutAndFaceSignIn() throws Exception {
        Student a = store.accounts.register("learner2", "Second Learner", "Second12345");
        store.accounts.logout();
        for (int i = 0; i < 5; i++) {
            final int k = i;
            failure(() -> store.accounts.login("learner2", "Wrong-pass" + k));
        }
        assertTrue(failure(() -> store.accounts.login("learner2", "Second12345")).startsWith("Too many failed attempts"));

        Student b = store.accounts.register("student3", "Third Student", "Third12345");
        double[] face = new double[128];
        double[] other = new double[128];
        for (int i = 0; i < 128; i++) {
            face[i] = Math.sin(i * 0.7) * 0.1;
            other[i] = Math.cos(i * 0.3) * 0.1;
        }
        assertTrue(failure(() -> store.accounts.enrollFace(new double[][] {face, face, face}, false)).contains("consent"));
        assertTrue(store.accounts.enrollFace(new double[][] {face, face, face}, true).hasFace);
        // The template is stored protected, not as numbers.
        String stored = store.db.scalar("SELECT face_template FROM students WHERE id = ?", b.id);
        assertTrue(stored.startsWith("v1:"));
        assertFalse(stored.contains(String.valueOf(Math.round(face[1] * 1e6) / 1e6)));
        store.accounts.logout();
        assertEquals(b.id, store.accounts.faceLogin("student3", face).id);
        store.accounts.logout();
        assertEquals("identified without username", b.id, store.accounts.faceLogin(null, face).id);
        store.accounts.logout();
        assertTrue(failure(() -> store.accounts.faceLogin("student3", other)).contains("not recognised"));
        assertTrue(failure(() -> store.accounts.faceLogin(a.username, face)).contains("not set up"));
        Settings s = store.settings();
        s.faceLoginEnabled = false;
        store.saveSettings(s);
        assertTrue(failure(() -> store.accounts.faceLogin("student3", face)).contains("turned off"));

        // Deleting an account removes its learning data.
        store.accounts.login("student3", "Third12345");
        store.accounts.deleteAccount("Third12345");
        assertNull(store.student());
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM students WHERE id = ?", b.id));
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM score_events WHERE student_id = ?", b.id));
        Map<String, String> none = null;
        assertNull(none);
        List<ContentValues> audit = store.db.rows("SELECT action FROM audit_log");
        assertTrue(audit.toString().contains("login_failed"));
    }
}
