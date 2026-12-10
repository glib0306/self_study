package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;
import android.content.Context;

import androidx.test.core.app.ApplicationProvider;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.CourseCatalog;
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

    private static String text(String name) throws Exception {
        try (InputStream in = new FileInputStream(fixture(name))) {
            return Bytes.utf8(Bytes.readAll(in, 1 << 24));
        }
    }

    /** A fixture .pau offered under another file name (as in the walbong folder). */
    private static Library.PackageSource source(final String fixtureName, final String shownName) {
        return new Library.PackageSource() {
            @Override
            public String name() {
                return shownName;
            }

            @Override
            public long size() {
                try {
                    return fixture(fixtureName).length();
                } catch (Exception e) {
                    return -1;
                }
            }

            @Override
            public InputStream open() throws Exception {
                return new FileInputStream(fixture(fixtureName));
            }
        };
    }

    /**
     * Course list (.pcs) of a QR License Number Generator that is not linked
     * with the Problem Editor: the list is verified, its courses are installed
     * without confirming a publisher, and the generator's licenses open
     * exactly the listed packages.
     */
    @Test
    public void courseListFromGenerator() throws Exception {
        store.accounts.register("student2", "Casey Student", "Learn12345");
        JSONObject cl = json("course-list.json");
        String courseId = expected.getString("courseId");

        assertTrue(failure(() -> store.library.importCatalog(text("course-list-forged.pcs"))).contains("signature"));
        assertTrue(failure(() -> store.library.importCatalog("{\"body\":{},\"signature\":\"x\"}")).contains("not a course list"));
        assertTrue(store.library.catalog().isEmpty());

        CourseCatalog c = store.library.importCatalog(text("course-list.pcs"));
        assertEquals(cl.getString("issuerFingerprint"), c.issuerFingerprint);
        assertEquals("Education Center", c.issuerName);
        List<Library.CatalogCourse> rows = store.library.catalog();
        assertEquals(1, rows.size());
        assertEquals(cl.getString("packageId"), rows.get(0).packageId);
        assertEquals(cl.getString("headerSha256"), rows.get(0).headerSha256);
        assertEquals(25.0, rows.get(0).price, 0.0001);
        assertEquals("PY-101", rows.get(0).code);
        assertNull(rows.get(0).installed);

        // Header of a package read from a stream (no copy): identifies the listed file.
        try (InputStream in = new FileInputStream(fixture("course.pau"))) {
            assertEquals(cl.getString("headerSha256"), CourseCatalog.headerSha256(in));
        }

        // Missing file: a clear message, nothing installed.
        List<Library.InstallOutcome> none = store.library.installFromCatalog(java.util.Collections.singletonList(rows.get(0).packageId),
            java.util.Collections.singletonList(source("stranger.pau", "course.pau")));
        assertFalse(none.get(0).ok);
        assertTrue(none.get(0).message, none.get(0).message.contains("was not found"));

        // Renamed copy beside another package: found by its signed header and installed.
        List<Library.InstallOutcome> out = store.library.installFromCatalog(java.util.Collections.singletonList(rows.get(0).packageId),
            java.util.Arrays.asList(source("stranger.pau", "other.pau"), source("course.pau", "Python copy.pau")));
        assertTrue(out.get(0).message, out.get(0).ok);
        assertEquals("this", store.library.catalog().get(0).installed);
        Library.Pkg p = store.library.packageFor(courseId);
        assertTrue("listed package must be trusted without confirming its publisher", store.library.packageTrusted(p));
        assertFalse(store.library.isTrusted(p.publisherFp));
        assertTrue(failure(() -> store.library.load(courseId)).contains("not authorized"));

        // The generator's license (device-bound, QR only) opens the listed package.
        assertEquals(LicenseToken.ACTIVE, store.licenses.activate(cl.getJSONObject("listed").getString("compact"), null).state);
        assertNotNull(store.library.load(courseId));

        // A package the list does not name stays closed to that generator.
        store.library.remove(courseId);
        importFile("stranger.pau");
        String why = failure(() -> store.licenses.activate(cl.getJSONObject("notListed").getString("token"), null));
        assertTrue(why, why.contains("different publisher"));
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
        // Adaptive practice: the wrongly answered question comes first and is recommended, the mastered one last.
        String q0 = qs.getJSONObject(0).getString("id");
        String q1 = qs.getJSONObject(1).getString("id");
        com.selfstudy.learningexplorer.core.Adaptive.Ranking ranking = store.learning.practiceRanking(courseId, qs);
        assertEquals(q1, ranking.order.get(0));
        assertEquals(q0, ranking.order.get(ranking.order.size() - 1));
        assertTrue(ranking.hints.get(q1).recommended);
        assertTrue(ranking.hints.get(q0).mastered);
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
        // The teacher sees question names and correct answers, not only IDs.
        assertEquals(6, rec.getJSONObject("questionTitles").length());
        java.util.Iterator<String> qids = rec.getJSONObject("questionTitles").keys();
        while (qids.hasNext()) {
            String qid = qids.next();
            assertTrue(qid, rec.getJSONObject("questionTitles").getString(qid).length() > 0 && !rec.getJSONObject("questionTitles").getString(qid).equals(qid));
        }
        assertTrue(rec.getJSONObject("questionAnswers").length() >= 5);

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

        // Score rules are fixed: rules saved by an older version are ignored.
        store.db.setSetting("settings", new JSONObject().put("scoreRules", new JSONObject().put("sectionCompleted", 7).put("minScore", 0)).toString());
        Store.resetForTests();
        store = Store.get(context);
        store.accounts.login("student1", "Learn12345");
        assertEquals(-100, store.score.rules().minScore);
        String second = flat.get(1).section.getString("id");
        assertEquals(5, store.learning.complete(courseId, second));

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
    public void scoreBelowZeroLocksStudyingUntilAScoreCodeIsRedeemed() throws Exception {
        final JSONObject codes = json("score-codes.json");
        final Student s = store.accounts.register("student1", "Alex Student", "Learn12345");
        // Without a trusted publisher no code can be checked.
        assertTrue(failure(() -> store.score.redeem(codes.getString("anyStudent"))).contains("No trusted course publisher"));
        importFile("course.pau");
        final String courseId = expected.getString("courseId");
        store.library.trustPackagePublisher(courseId);
        store.licenses.activate(lic.getJSONObject("qrOnly").getString("token"), null);
        final JSONObject doc = store.library.load(courseId);
        final String section = Learning.flatSections(doc).get(0).section.getString("id");
        final String question = expected.getJSONArray("questionIds").getString(0);
        assertFalse(store.score.isBlocked(s.id));
        store.learning.open(courseId, section);

        // The score stops at -100; at 0 or less sections, practice, completion and new assessments are refused.
        // Exactly 0 locks; 1 point is enough to study.
        store.score.apply(s.id, "adjust", -store.score.current(s.id), null, null, "test");
        assertEquals(0, store.score.current(s.id));
        assertTrue(store.score.isBlocked(s.id));
        assertTrue(failure(() -> store.learning.open(courseId, section)).contains("0 or less"));
        store.score.apply(s.id, "adjust", 1, null, null, "test");
        assertFalse(store.score.isBlocked(s.id));
        store.learning.open(courseId, section);
        store.score.apply(s.id, "adjust", -5000, null, null, "test");
        assertEquals(-100, store.score.current(s.id));
        assertTrue(store.score.isBlocked(s.id));
        assertTrue(failure(() -> store.learning.open(courseId, section)).contains("0 or less"));
        assertTrue(failure(() -> store.learning.complete(courseId, section)).contains("0 or less"));
        assertTrue(failure(() -> store.learning.practiceCheck(courseId, question, new JSONObject())).contains("0 or less"));
        assertTrue(failure(() -> store.exams.start(courseId, expected.getString("assessmentId"))).contains(store.deviceId));

        // Rejected codes change nothing.
        assertTrue(failure(() -> store.score.redeem(codes.getString("otherDevice"))).contains("another device"));
        assertTrue(failure(() -> store.score.redeem(codes.getString("otherStudent"))).contains("someone-else"));
        assertTrue(failure(() -> store.score.redeem(codes.getString("untrusted"))).contains("trusted license generator"));
        assertTrue(failure(() -> store.score.redeem(codes.getString("expiredCert"))).contains("expired"));
        assertTrue(failure(() -> store.score.redeem(codes.getString("tooManyPoints"))).contains("damaged"));
        assertTrue(failure(() -> store.score.redeem(codes.getString("tampered"))).contains("signature is invalid"));
        assertTrue(failure(() -> store.score.redeem("SLSPS1.garbage")).contains("not a learning score code"));
        assertTrue(failure(() -> store.score.redeem("SLSPS2.1234")).contains("damaged"));
        String bad = codes.getString("anyStudent");
        assertTrue(failure(() -> store.score.redeem(bad.substring(0, bad.length() - 15))).contains("damaged"));
        assertTrue(failure(() -> store.score.redeem(lic.getJSONObject("qrOnly").getString("token"))).contains("not a learning score code"));
        assertTrue(failure(() -> store.score.redeem("  ")).contains("Enter or scan"));
        assertEquals(-100, store.score.current(s.id));
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM score_codes"));

        // A valid code (with whitespace from copying) adds its points once and unlocks studying.
        String good = codes.getString("anyStudent");
        assertEquals(150, store.score.redeem(good.substring(0, 40) + "\n " + good.substring(40)));
        assertEquals(50, store.score.current(s.id));
        assertFalse(store.score.isBlocked(s.id));
        store.learning.open(courseId, section);
        assertTrue(failure(() -> store.score.redeem(codes.getString("anyStudent"))).contains("already used"));
        assertEquals(20, store.score.redeem(codes.getString("forStudent1")));
        assertEquals(70, store.score.current(s.id));
        // The first form (SLSPS1) and codes carrying the certificate as JSON are still accepted.
        assertEquals(150, store.score.redeem(codes.getString("legacySlsps1")));
        assertEquals(150, store.score.redeem(codes.getString("jsonCertForm")));
        assertEquals(370, store.score.current(s.id));
        ContentValues last = store.score.events(s.id, 1).get(0);
        assertEquals("adjust", last.getAsString("kind"));
        assertEquals(4, store.db.count("SELECT COUNT(*) FROM score_codes WHERE student_id = ?", s.id));
        // The redeemed points are a score event, so they reach the administrator in the next sync file.
        assertTrue(store.db.count("SELECT COUNT(*) FROM sync_outbox WHERE entity = ? AND payload LIKE '%Score code%'", SyncOutbox.SCORE) >= 2);
    }

    @Test
    public void crackedDeviceIsResetLockedReportedAndUnlocked() throws Exception {
        final JSONObject codes = json("score-codes.json");
        final Student s = store.accounts.register("student1", "Alex Student", "Learn12345");
        importFile("course.pau");
        final String courseId = expected.getString("courseId");
        store.library.trustPackagePublisher(courseId);
        store.licenses.activate(lic.getJSONObject("qrOnly").getString("token"), null);
        assertEquals(1, store.db.count("SELECT COUNT(*) FROM license_proof WHERE course_id = ?", courseId));
        final String section = Learning.flatSections(store.library.load(courseId)).get(0).section.getString("id");
        store.learning.complete(courseId, section);

        // A genuine device: nothing found, the HW- ID is shown, an unlock code is not needed.
        assertFalse(store.integrity.check().cracked);
        assertEquals(store.deviceId, store.displayDeviceId());
        assertTrue(store.displayDeviceId().startsWith("HW-"));
        assertTrue(failure(() -> store.score.redeem(codes.getString("unlock"))).contains("not locked"));

        // A cracked build opens the course without a license: activity without a signed license on record.
        final long progressBefore = store.db.count("SELECT COUNT(*) FROM section_progress");
        final int scoreBefore = store.score.current(s.id);
        assertTrue(progressBefore > 0);
        store.db.exec("DELETE FROM license_proof");
        Integrity.State st = store.integrity.check();
        assertTrue(st.cracked);
        assertTrue(st.reasons.get(0).contains("without an activated license"));
        // Every student's study history is reset; accounts and courses stay.
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM section_progress"));
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM score_events"));
        assertEquals(1, store.db.count("SELECT COUNT(*) FROM students"));
        assertEquals(Integrity.crackedId(store.deviceId), store.displayDeviceId());
        assertTrue(store.displayDeviceId().startsWith("HX-"));
        assertTrue(store.displayDeviceId().endsWith(store.deviceId.substring(3)));

        // Learning, activation and purchase requests are locked; the request carries only the HX- ID.
        assertTrue(store.score.isBlocked(s.id));
        assertTrue(failure(() -> store.library.load(courseId)).contains("locked"));
        assertTrue(failure(() -> store.learning.open(courseId, section)).contains("locked"));
        assertTrue(failure(() -> store.licenses.activate(lic.getJSONObject("qrOnly").getString("token"), null)).contains("locked"));
        assertEquals(store.displayDeviceId(), store.licenses.purchaseRequest(courseId, null));

        // The results file tells the teacher, even with no results.
        JSONObject file = store.exams.exportResults();
        JSONObject device = file.getJSONObject("device");
        assertTrue(device.getBoolean("cracked"));
        assertEquals(store.displayDeviceId(), device.getString("machineId"));
        assertEquals("student1", device.getJSONArray("students").getString(0));
        assertEquals(0, file.getJSONArray("results").length());

        // Restoring the database setting does not clear the lock (the file beside it remembers).
        store.db.exec("DELETE FROM settings WHERE key = 'deviceIntegrity'");
        assertTrue(store.integrity.cracked());

        // Score codes do not help; an unlock code for another device neither.
        assertTrue(failure(() -> store.score.redeem(codes.getString("anyStudent"))).contains("unlock code"));
        assertTrue(failure(() -> store.score.redeem(codes.getString("unlockOtherDevice"))).contains("another device"));
        // The unlock code from the generator lifts the lock once, restores the study history and adds its 300 points.
        assertTrue(store.integrity.hasBackup());
        assertEquals(300, store.score.redeem(codes.getString("unlock")));
        assertFalse(store.integrity.cracked());
        assertFalse(store.integrity.hasBackup());
        assertEquals(progressBefore, store.db.count("SELECT COUNT(*) FROM section_progress"));
        assertEquals(scoreBefore + 300, store.score.current(s.id));
        assertEquals(store.deviceId, store.displayDeviceId());
        assertFalse(store.score.isBlocked(s.id));
        store.library.load(courseId);
        store.learning.open(courseId, section);
        assertTrue(failure(() -> store.score.redeem(codes.getString("unlock"))).contains("not locked"));
        // The restored history is not judged a second time.
        assertFalse(store.integrity.check().cracked);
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
