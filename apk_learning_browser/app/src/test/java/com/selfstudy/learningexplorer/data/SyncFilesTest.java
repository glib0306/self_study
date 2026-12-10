package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;
import android.content.Context;
import android.database.sqlite.SQLiteDatabase;

import androidx.test.core.app.ApplicationProvider;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.DeviceKeys;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * File-based synchronisation (QR_license_generator/shared/syncfile.ts):
 * signed .slspstatus files written with the Windows Learning Browser's code
 * by the issuer of the SLSP2 license fixtures (tools/make-test-fixtures.js),
 * blocking and unblocking courses, the .slspsync export and the database
 * migration from version 1.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 17, manifest = Config.NONE, application = android.app.Application.class)
public class SyncFilesTest {
    private Context context;
    private Store store;
    private JSONObject lic;
    private JSONObject st;
    private String courseId;

    private static File fixture(String name) throws Exception {
        URL u = SyncFilesTest.class.getClassLoader().getResource("fixtures/" + name);
        assertNotNull("missing fixture " + name + " (run node tools/make-test-fixtures.js)", u);
        return new File(u.toURI());
    }

    private static byte[] bytes(String name) throws Exception {
        try (InputStream in = new FileInputStream(fixture(name))) {
            return Bytes.readAll(in, 1 << 24);
        }
    }

    private static JSONObject json(String name) throws Exception {
        return new JSONObject(Bytes.utf8(bytes(name)));
    }

    private static List<LicenseToken.TrustedKey> trusted() throws Exception {
        JSONObject p = json("publisher.json");
        return Collections.singletonList(new LicenseToken.TrustedKey(p.getString("fingerprint"), Bytes.fromBase64(p.getString("der"))));
    }

    private static byte[] unhex(String s) {
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
        return b;
    }

    private interface Call {
        void call() throws Exception;
    }

    private static String failure(Call c) {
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

    @Before
    public void setUp() throws Exception {
        context = ApplicationProvider.getApplicationContext();
        lic = json("licenses.json");
        st = json("status-expected.json");
        courseId = st.getString("courseId");
    }

    private void openStore() throws Exception {
        Db db = new Db(context);
        db.setSetting("deviceSeed", lic.getString("deviceSeed"));
        db.close();
        Store.resetForTests();
        store = Store.get(context);
        assertEquals(lic.getString("machineId"), store.deviceId);
    }

    private void installCourse() throws Exception {
        File f = fixture("course.pau");
        try (InputStream in = new FileInputStream(f)) {
            store.library.importStream(in, f.length(), null);
        }
        store.library.trustPackagePublisher(courseId);
    }

    private Licenses.Info activate(String which) throws Exception {
        return store.licenses.activate(lic.getJSONObject(which).getString("token"), lic.getJSONObject(which).getString("number"));
    }

    private SyncFiles.StatusSummary importStatus(String name) throws Exception {
        return store.sync.importStatus(bytes(name));
    }

    /* ---------------- status file verification ---------------- */

    @Test
    public void statusFileVerification() throws Exception {
        long now = System.currentTimeMillis();
        List<LicenseToken.TrustedKey> trusted = trusted();
        SyncFiles.StatusFile f = SyncFiles.verifyStatus(bytes("status-revoke.slspstatus"), trusted, now);
        assertEquals("QR License Generator", f.certificateName);
        assertEquals(trusted.get(0).fingerprint, f.publisherFingerprint);
        assertEquals(2, f.entries.size());
        assertEquals(0, f.outOfScope);
        assertEquals(st.getString("licenseId"), f.entries.get(0).licenseId);
        assertEquals("revoked", f.entries.get(0).status);
        assertEquals(LicenseToken.parseIso(st.getString("revokeAt")).getTime(), f.entries.get(0).updatedMs);

        // The body was changed after signing.
        assertTrue(failure(() -> SyncFiles.verifyStatus(bytes("status-tampered.slspstatus"), trusted, now)).contains("signature is invalid"));
        // Generator certified by a publisher this device does not trust.
        assertTrue(failure(() -> SyncFiles.verifyStatus(bytes("status-untrusted.slspstatus"), trusted, now)).contains("not issued by a trusted license generator"));
        // A generator licensing other courses only: its entries for this course are ignored.
        SyncFiles.StatusFile scoped = SyncFiles.verifyStatus(bytes("status-out-of-scope.slspstatus"), trusted, now);
        assertEquals(0, scoped.entries.size());
        assertEquals(1, scoped.outOfScope);
        // Certificate validity window (with clock skew), as for SLSP2 licenses.
        assertTrue(failure(() -> SyncFiles.verifyStatus(bytes("status-revoke.slspstatus"), trusted, now + 400L * 86400000)).contains("certificate has expired"));
        // Times relative to the certificate's own start ("nb"), not to when the fixtures were made.
        String cert = json("status-revoke.slspstatus").getString("certificate");
        long nb = LicenseToken.parseIso(new JSONObject(Bytes.utf8(Bytes.fromBase64(cert.split("\\.")[1]))).getString("nb")).getTime();
        assertTrue(failure(() -> SyncFiles.verifyStatus(bytes("status-revoke.slspstatus"), trusted, nb - 3600000)).contains("not valid yet"));
        SyncFiles.verifyStatus(bytes("status-revoke.slspstatus"), trusted, nb - 5 * 60000); // within the 10-minute skew
        // Signature by the certificate key only: the certificate of another file does not fit this body.
        JSONObject swapped = json("status-revoke.slspstatus");
        swapped.put("certificate", json("status-out-of-scope.slspstatus").getString("certificate"));
        assertTrue(failure(() -> SyncFiles.verifyStatus(Bytes.utf8(swapped.toString()), trusted, now)).contains("signature is invalid"));
        // Not a status file / newer format / no trusted publisher.
        assertTrue(failure(() -> SyncFiles.verifyStatus(Bytes.utf8("{\"format\":\"slsp-sync\"}"), trusted, now)).contains("not a license status file"));
        assertTrue(failure(() -> SyncFiles.verifyStatus(Bytes.utf8("not json"), trusted, now)).contains("not a license status file"));
        JSONObject newer = json("status-revoke.slspstatus").put("formatVersion", 2);
        assertTrue(failure(() -> SyncFiles.verifyStatus(Bytes.utf8(newer.toString()), trusted, now)).contains("newer version"));
        assertTrue(failure(() -> SyncFiles.verifyStatus(bytes("status-revoke.slspstatus"), Collections.<LicenseToken.TrustedKey>emptyList(), now)).contains("No trusted course publisher"));
        // A damaged certificate.
        JSONObject badCert = json("status-revoke.slspstatus").put("certificate", "SLSPC1.abc");
        assertTrue(failure(() -> SyncFiles.verifyStatus(Bytes.utf8(badCert.toString()), trusted, now)).contains("damaged"));

        assertTrue(SyncFiles.isStatusFileName("Licenses-2026.SLSPSTATUS"));
        assertFalse(SyncFiles.isStatusFileName(".hidden.slspstatus"));
        assertFalse(SyncFiles.isStatusFileName("course.pau"));
        assertTrue(SyncFiles.statusBlocks("revoked") && SyncFiles.statusBlocks("deactivated"));
        assertFalse(SyncFiles.statusBlocks("activated") || SyncFiles.statusBlocks("issued") || SyncFiles.statusBlocks(null));
    }

    /* ---------------- blocking and unblocking ---------------- */

    @Test
    public void revocationBlocksAndActivationUnblocks() throws Exception {
        openStore();
        store.accounts.register("student1", "Alex Student", "Learn12345");
        installCourse();
        String licenseId = st.getString("licenseId");
        assertEquals(licenseId, activate("delegated").id);
        store.library.load(courseId);
        String assessmentId = json("course-expected.json").getString("assessmentId");

        // Revoked: the course is blocked (content and assessments), lists show why.
        SyncFiles.StatusSummary s = importStatus("status-revoke.slspstatus");
        assertEquals(1, s.applied);
        assertEquals(1, s.unknown);
        assertEquals(0, s.older);
        assertEquals(0, s.outOfScope);
        assertEquals(1, s.blocked);
        assertEquals("QR License Generator", s.issuer);
        Licenses.Info info = store.licenses.status(courseId);
        assertEquals(Licenses.REVOKED, info.state);
        assertEquals("License revoked by the administrator.", info.reason);
        assertEquals("revoked", info.serverStatus);
        assertEquals("Refund", info.serverReason);
        assertFalse(store.library.isLoaded(courseId));
        assertTrue(failure(() -> store.library.load(courseId)).contains("revoked by the administrator"));
        assertTrue(failure(() -> store.exams.start(courseId, assessmentId)).contains("revoked by the administrator"));
        assertTrue(failure(() -> store.learning.open(courseId, "any")).contains("revoked by the administrator"));
        Reports.CourseSummary c = store.reports.courses().get(0);
        assertEquals(Licenses.REVOKED, c.license);
        assertEquals("License revoked by the administrator.", c.licenseReason);
        assertEquals(Licenses.REVOKED, store.licenses.verify(courseId).state);

        // The same file again changes nothing (entries are not newer).
        s = importStatus("status-revoke.slspstatus");
        assertEquals(0, s.applied);
        assertEquals(2, s.older);

        // A revoked license cannot be activated again on this device.
        store.licenses.remove(licenseId);
        assertTrue(failure(() -> activate("delegated")).contains("revoked by the administrator"));

        // A newer 'activated' entry unblocks (kept while the license is not on the device, applied on activation).
        s = importStatus("status-activate-newer.slspstatus");
        assertEquals(0, s.applied);
        assertEquals(1, s.unknown);
        assertEquals(LicenseToken.ACTIVE, activate("delegated").state);
        store.library.load(courseId);
        assertEquals(LicenseToken.ACTIVE, store.licenses.status(courseId).state);
        assertEquals("activated", store.licenses.status(courseId).serverStatus);

        // An older revocation never undoes the newer activation.
        s = importStatus("status-revoke-older.slspstatus");
        assertEquals(0, s.applied);
        assertEquals(1, s.older);
        assertEquals(LicenseToken.ACTIVE, store.licenses.status(courseId).state);
        assertNotNull(store.exams.start(courseId, assessmentId));

        // Out of the generator's scope, tampered and untrusted files change nothing.
        s = importStatus("status-out-of-scope.slspstatus");
        assertEquals(0, s.applied);
        assertEquals(1, s.outOfScope);
        assertTrue(failure(() -> importStatus("status-tampered.slspstatus")).contains("signature is invalid"));
        assertTrue(failure(() -> importStatus("status-untrusted.slspstatus")).contains("not issued by a trusted"));
        assertEquals(LicenseToken.ACTIVE, store.licenses.status(courseId).state);

        // Deactivated by the administrator: that license is blocked; the course stays open with the other valid license.
        String publisherLicenseId = st.getString("publisherLicenseId");
        activate("good");
        s = importStatus("status-deactivate-publisher.slspstatus");
        assertEquals(1, s.applied);
        assertEquals(1, s.blocked);
        boolean seen = false;
        for (Licenses.Info i : store.licenses.list())
            if (i.id.equals(publisherLicenseId)) {
                seen = true;
                assertEquals(Licenses.DEACTIVATED, i.state);
                assertEquals("License deactivated by the administrator.", i.reason);
            }
        assertTrue(seen);
        assertEquals(LicenseToken.ACTIVE, store.licenses.status(courseId).state);
        assertNotNull(store.sync.lastStatusImportAt());
        assertTrue(store.db.rows("SELECT action FROM audit_log").toString().contains("status_import"));
    }

    /* ---------------- export ---------------- */

    /**
     * Opens a signed .slspsync envelope (syncfile.ts SignedSyncFile) as the
     * generator does: signature over the decoded body bytes with deviceKey,
     * deviceId equal to the body's; returns the body.
     */
    static JSONObject openSigned(byte[] file) throws Exception {
        JSONObject env = new JSONObject(Bytes.utf8(file));
        assertEquals("slsp-sync", env.getString("format"));
        assertEquals(2, env.getInt("formatVersion"));
        assertEquals(6, env.length());
        String body64 = env.getString("body");
        assertTrue("base64url without padding", body64.matches("[A-Za-z0-9_-]*"));
        assertTrue(env.getString("signature").matches("[A-Za-z0-9_-]+"));
        byte[] body = Bytes.fromBase64(body64);
        byte[] key = Bytes.fromBase64(env.getString("deviceKey"));
        assertEquals(65, key.length);
        assertTrue("signature verifies", DeviceKeys.verify(body, Bytes.fromBase64(env.getString("signature")), key));
        JSONObject o = new JSONObject(Bytes.utf8(body));
        assertEquals(env.getString("deviceId"), o.getString("deviceId"));
        return o;
    }

    private JSONObject export(boolean all) throws Exception {
        SyncFiles.Export e = store.sync.begin(all);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        store.sync.write(e, out);
        store.sync.finish(e);
        JSONObject env = new JSONObject(Bytes.utf8(out.toByteArray()));
        assertEquals(Bytes.base64url(store.licenses.deviceKeys().signPublic), env.getString("deviceKey"));
        JSONObject o = openSigned(out.toByteArray());
        assertEquals(e.changes, o.getJSONArray("changes").length());
        assertEquals(out.size(), e.bytes);
        assertTrue(e.fileName, e.fileName.matches("HW-[0-9A-F]{12}-\\d{8}-\\d{4}\\.slspsync"));
        assertTrue(e.fileName.startsWith(store.deviceId + "-"));
        return o;
    }

    @Test
    public void syncFileExport() throws Exception {
        openStore();
        Student me = store.accounts.register("student1", "Alex Student", "Learn12345");
        double[] face = new double[128];
        for (int i = 0; i < 128; i++) face[i] = Math.sin(i * 0.7) * 0.1;
        store.accounts.enrollFace(new double[][] {face, face, face}, true);
        installCourse();
        activate("good");
        JSONObject doc = store.library.load(courseId);
        String section = Learning.flatSections(doc).get(0).section.getString("id");
        store.learning.open(courseId, section);
        store.learning.complete(courseId, section);
        Exams.Attempt at = store.exams.start(courseId, json("course-expected.json").getString("assessmentId"));
        store.exams.submit(at.id, new JSONObject(), false);
        store.licenses.remove(lic.getJSONObject("good").getString("licenseId"));
        long total = store.outbox.total();
        assertEquals(total, store.outbox.pending());

        // Written but not finished (e.g. the file could not be closed): nothing counts as exported.
        store.sync.write(store.sync.begin(false), new ByteArrayOutputStream());
        assertEquals(total, store.outbox.pending());
        assertNull(store.sync.lastExportAt());

        // The exact file of the next export, for the signature checks below and the TypeScript cross-check.
        SyncFiles.Export pe = store.sync.begin(true);
        ByteArrayOutputStream peek = new ByteArrayOutputStream();
        store.sync.write(pe, peek);
        byte[] signed = peek.toByteArray();
        File cross = new File("build/test-crosscheck");
        cross.mkdirs();
        try (FileOutputStream o = new FileOutputStream(new File(cross, "export.slspsync"))) {
            o.write(signed);
        }
        // A body changed after signing, or a signature by another key, does not verify.
        JSONObject env = new JSONObject(Bytes.utf8(signed));
        byte[] body = Bytes.fromBase64(env.getString("body"));
        byte[] sig = Bytes.fromBase64(env.getString("signature"));
        byte[] key = Bytes.fromBase64(env.getString("deviceKey"));
        body[body.length / 2] ^= 1;
        assertFalse(DeviceKeys.verify(body, sig, key));
        body[body.length / 2] ^= 1;
        assertTrue(DeviceKeys.verify(body, sig, key));
        assertFalse(DeviceKeys.verify(body, sig, DeviceKeys.generate().signPublic));

        JSONObject f = export(false);
        assertEquals("slsp-sync", f.getString("format"));
        assertEquals(2, f.getInt("formatVersion"));
        assertEquals("android", f.getString("platform"));
        assertEquals(store.deviceId, f.getString("deviceId"));
        assertFalse(f.getString("deviceName").isEmpty());
        assertEquals("1.0.0", f.getString("appVersion"));
        assertNotNull(LicenseToken.parseIso(f.getString("exportedAt")));
        JSONArray changes = f.getJSONArray("changes");
        assertEquals(total, changes.length());
        Set<String> entities = new HashSet<>();
        long last = 0;
        for (int i = 0; i < changes.length(); i++) {
            JSONObject c = changes.getJSONObject(i);
            assertTrue("changeIds ascending", c.getLong("changeId") > last);
            last = c.getLong("changeId");
            entities.add(c.getString("entity") + ":" + c.getString("op"));
            assertFalse(c.getString("entityId").isEmpty());
            assertNotNull(c.getJSONObject("payload"));
            assertNotNull(LicenseToken.parseIso(c.getString("createdAt")));
            assertTrue(c.has("studentId"));
        }
        for (String e : new String[] {"student:create", "license:activate", "license:deactivate", "progress:upsert", "result:create", "score:create"})
            assertTrue(e + " in " + entities, entities.contains(e));
        for (int i = 0; i < changes.length(); i++) {
            JSONObject c = changes.getJSONObject(i);
            if ("license".equals(c.getString("entity")) && "activate".equals(c.getString("op"))) {
                assertEquals(lic.getJSONObject("good").getString("licenseId"), c.getString("entityId"));
                assertEquals(courseId, c.getJSONObject("payload").getString("courseId"));
                assertEquals(store.deviceId, c.getJSONObject("payload").getString("deviceId"));
            }
            if ("student".equals(c.getString("entity"))) assertEquals(me.username, c.getJSONObject("payload").getString("username"));
        }
        // No secrets anywhere in the file.
        String text = f.toString();
        ContentValues row = store.db.row("SELECT password_hash, face_template FROM students WHERE id = ?", me.id);
        assertNotNull(row.getAsString("face_template"));
        assertFalse(text.contains(row.getAsString("password_hash")));
        assertFalse(text.contains(row.getAsString("face_template")));
        assertFalse(text.contains("Learn12345"));
        assertFalse(text.contains("PY-7K2Q-9M4D-3X8B-5N6R"));
        assertFalse(text.contains("5N6R"));
        assertFalse(text.toLowerCase().contains(lic.getString("cekHex")));
        assertFalse(text.contains(Bytes.base64(unhex(lic.getString("cekHex")))));
        assertFalse(text.contains(lic.getJSONObject("good").getString("token")));
        assertFalse(text.contains("password"));
        assertFalse(text.contains("faceTemplate"));
        assertEquals(0, store.outbox.pending());
        assertNotNull(store.sync.lastExportAt());

        // The second export contains only the new rows.
        store.accounts.updateProfile("Alex S.");
        JSONObject second = export(false);
        JSONArray c2 = second.getJSONArray("changes");
        assertEquals(1, c2.length());
        assertEquals("student", c2.getJSONObject(0).getString("entity"));
        assertEquals("update", c2.getJSONObject(0).getString("op"));
        assertEquals("Alex S.", c2.getJSONObject(0).getJSONObject("payload").getString("displayName"));
        assertTrue(c2.getJSONObject(0).getLong("changeId") > last);
        assertEquals(0, export(false).getJSONArray("changes").length());

        // "Export all again" writes every row once more.
        assertEquals(total + 1, export(true).getJSONArray("changes").length());
        assertEquals(0, store.outbox.pending());

        // A device name set by the student is used.
        Settings s = store.settings();
        s.deviceName = Settings.deviceName("  Alex's phone\n");
        store.saveSettings(s);
        assertEquals("Alex's phone", export(false).getString("deviceName"));
    }

    @Test
    public void syncFileName() {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.set(2026, java.util.Calendar.DECEMBER, 8, 15, 30, 5);
        assertEquals("HW-9C4A2E7B1D8F-20261208-1530.slspsync", SyncFiles.syncFileName("HW-9C4A2E7B1D8F", c.getTimeInMillis()));
        c.set(2027, java.util.Calendar.JANUARY, 2, 3, 4, 0);
        assertEquals("HW-9C4A2E7B1D8F-20270102-0304.slspsync", SyncFiles.syncFileName("HW-9C4A2E7B1D8F", c.getTimeInMillis()));
    }

    /* ---------------- migration ---------------- */

    @Test
    public void migrationFromVersion1KeepsData() throws Exception {
        Store.resetForTests();
        File path = context.getDatabasePath("learning-explorer.db");
        path.getParentFile().mkdirs();
        SQLiteDatabase v1 = SQLiteDatabase.openOrCreateDatabase(path, null);
        for (String sql : Db.SCHEMA) v1.execSQL(sql);
        v1.execSQL("INSERT INTO settings (key, value) VALUES ('deviceSeed', ?)", new Object[] {lic.getString("deviceSeed")});
        v1.execSQL("INSERT INTO students (id, username, display_name, password_hash, created_at) VALUES ('s1', 'old', 'Old Student', 'hash', '2026-01-01T00:00:00.000Z')");
        v1.execSQL("INSERT INTO sync_outbox (entity, entity_id, op, payload, student_id, created_at) VALUES ('student', 's1', 'create', '{\"id\":\"s1\",\"username\":\"old\"}', 's1', '2026-01-01T00:00:00.000Z')");
        v1.execSQL("INSERT INTO sync_outbox (entity, entity_id, op, payload, student_id, created_at, synced_at) VALUES ('student', 's1', 'update', '{}', 's1', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')");
        // Study from before the crack check: kept as the baseline, not judged.
        v1.execSQL("INSERT INTO section_progress (student_id, course_id, section_id, status, updated_at) VALUES ('s1', 'old-course', 'sec1', 'completed', '2026-01-01T00:00:00.000Z')");
        v1.setVersion(1);
        v1.close();

        store = Store.get(context);
        assertEquals(5, store.db.getReadableDatabase().getVersion());
        assertEquals(1, store.db.count("SELECT COUNT(*) FROM integrity_baseline WHERE course_id = 'old-course'"));
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM license_proof"));
        assertFalse(store.integrity.check().cracked);
        assertEquals(1, store.db.count("SELECT COUNT(*) FROM section_progress"));
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM catalog_courses"));
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM score_codes"));
        assertEquals(lic.getString("machineId"), store.deviceId);
        assertEquals("Old Student", store.db.scalar("SELECT display_name FROM students WHERE id = 's1'"));
        assertEquals(2, store.outbox.total());
        assertEquals(1, store.outbox.pending());
        assertEquals(0, store.db.count("SELECT COUNT(*) FROM license_status"));
        assertEquals("ok", store.db.integrityCheck());
        // The migrated database works with the new features.
        JSONObject f = export(false);
        assertEquals(1, f.getJSONArray("changes").length());
        assertEquals("old", f.getJSONArray("changes").getJSONObject(0).getJSONObject("payload").getString("username"));
    }
}
