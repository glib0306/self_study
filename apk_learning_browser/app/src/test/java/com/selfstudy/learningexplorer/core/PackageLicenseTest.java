package com.selfstudy.learningexplorer.core;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/** .pau verification and decryption, and QR license rules, against packages made by the editor's code. */
public class PackageLicenseTest {
    private static String failure(ThrowingRunnable r) {
        try {
            r.run();
        } catch (UserException e) {
            return e.getMessage();
        } catch (Exception e) {
            throw new AssertionError("unexpected " + e, e);
        }
        fail("was accepted");
        return null;
    }

    interface ThrowingRunnable {
        void run() throws Exception;
    }

    @Test
    public void validPackageOpensAndDecrypts() throws Exception {
        JSONObject exp = Fixtures.obj("course-expected.json");
        JSONObject lic = Fixtures.obj("licenses.json");
        try (PauPackage p = PauPackage.open(Fixtures.file("course.pau"))) {
            assertEquals(exp.getString("courseId"), p.courseId);
            assertEquals(exp.getString("packageId"), p.packageId);
            assertEquals(exp.getString("keyId"), p.keyId);
            assertEquals(Fixtures.obj("publisher.json").getString("fingerprint"), p.publisherFingerprint);
            assertEquals("1.0.0", PauPackage.versionLabel(p.version));
            byte[] cek = Fixtures.unhex(lic.getString("cekHex"));
            JSONObject doc = p.decryptCourse(cek);
            assertEquals("Python Programming", doc.getJSONObject("course").getString("title"));
            assertEquals(3, doc.getJSONArray("chapters").length());
            JSONObject assets = exp.getJSONObject("assets");
            for (java.util.Iterator<String> it = assets.keys(); it.hasNext(); ) {
                String id = it.next();
                assertEquals(assets.getString(id), Bytes.sha256Hex(p.decryptAsset(id, cek)));
            }
            String m = failure(() -> p.decryptCourse(Bytes.random(32)));
            assertTrue(m, m.contains("Decryption failed"));
        }
    }

    @Test
    public void softwareGcmDecryptsPackage() throws Exception {
        AesGcm.usePlatform = false;
        try (PauPackage p = PauPackage.open(Fixtures.file("course.pau"))) {
            assertNotNull(p.decryptCourse(Fixtures.unhex(Fixtures.obj("licenses.json").getString("cekHex"))));
        } finally {
            AesGcm.usePlatform = true;
        }
    }

    @Test
    public void tamperedPackagesAreRejected() throws Exception {
        String m = failure(() -> PauPackage.open(Fixtures.file("tampered.pau")));
        assertTrue(m, m.startsWith("Integrity check failed"));
        m = failure(() -> PauPackage.open(Fixtures.file("extra-entry.pau")));
        assertTrue(m, m.contains("unexpected file evil.txt"));
        m = failure(() -> PauPackage.open(Fixtures.file("licenses.json")));
        assertEquals("The file is not a valid .pau package.", m);
    }

    @Test
    public void goodLicenseUnwrapsTheContentKey() throws Exception {
        JSONObject lic = Fixtures.obj("licenses.json");
        String machine = lic.getString("machineId");
        try (PauPackage p = PauPackage.open(Fixtures.file("course.pau"))) {
            LicenseToken t = LicenseToken.parse(lic.getJSONObject("good").getString("token"), Fixtures.publisher());
            assertNull(t.problem(LicenseToken.PackageInfo.of(p), machine, System.currentTimeMillis(), false));
            assertEquals(lic.getString("cekHex"), Bytes.hex(t.unwrapKey(lic.getJSONObject("good").getString("number"))));
            // Typed in lower case with spaces: normalised like on Windows.
            assertEquals(lic.getString("cekHex"), Bytes.hex(t.unwrapKey(lic.getString("goodLowerSpaced"))));
            String m = failure(() -> t.unwrapKey("PY-7K2Q-9M4D-3X8B-0000"));
            assertEquals("The license number does not match this license QR code.", m);
            // Device ID comparison ignores case.
            assertNull(t.problem(LicenseToken.PackageInfo.of(p), machine.toLowerCase(), System.currentTimeMillis(), false));
        }
    }

    @Test
    public void qrOnlyLicensesNeedNoNumber() throws Exception {
        JSONObject lic = Fixtures.obj("licenses.json");
        String machine = lic.getString("machineId");
        try (PauPackage p = PauPackage.open(Fixtures.file("course.pau"))) {
            // Version 2 (QR-only, SLSP1 and SLSP2): the QR code alone unwraps the content key; any number is ignored.
            for (String k : new String[] {"qrOnly", "qrOnlyDelegated"}) {
                LicenseToken t = LicenseToken.parse(lic.getJSONObject(k).getString("token"), Fixtures.publisher());
                assertEquals(k, LicenseToken.VERSION_QR_ONLY, t.version);
                assertTrue(k, !t.needsNumber());
                assertNull(t.problem(LicenseToken.PackageInfo.of(p), machine, System.currentTimeMillis(), false));
                assertEquals(lic.getString("cekHex"), Bytes.hex(t.unwrapKey(null)));
                assertEquals(lic.getString("cekHex"), Bytes.hex(t.unwrapKey("anything")));
            }
            // Version 1 still needs its number.
            LicenseToken v1 = LicenseToken.parse(lic.getJSONObject("good").getString("token"), Fixtures.publisher());
            assertEquals(LicenseToken.VERSION_NUMBER, v1.version);
            assertTrue(v1.needsNumber());
            assertTrue(failure(() -> v1.unwrapKey(null)).contains("needs its license number"));
            assertTrue(failure(() -> v1.unwrapKey("  ")).contains("needs its license number"));
            assertEquals("The license number does not match this license QR code.", failure(() -> v1.unwrapKey("SLSP-QR-ONLY-V2")));
            // A QR-only license is still bound to its device.
            LicenseToken other = LicenseToken.parse(lic.getJSONObject("qrOnlyOtherMachine").getString("token"), Fixtures.publisher());
            assertTrue(other.problem(LicenseToken.PackageInfo.of(p), machine, System.currentTimeMillis(), false).reason.contains("another device"));
        }
        // Changing the version (2 -> 1, or 3) breaks the signature or is unsupported.
        for (String k : new String[] {"qrOnly", "qrOnlyDelegated"}) {
            String token = lic.getJSONObject(k).getString("token");
            String[] parts = token.split("\\.");
            JSONObject payload = new JSONObject(Bytes.utf8(Bytes.fromBase64(parts[1])));
            payload.put("v", 1);
            parts[1] = Bytes.base64url(Bytes.utf8(payload.toString()));
            String forged = String.join(".", parts);
            assertTrue(k, failure(() -> LicenseToken.parse(forged, Fixtures.publisher())).contains("signature is invalid"));
        }
        JSONObject v1Payload = new JSONObject(Bytes.utf8(Bytes.fromBase64(lic.getJSONObject("good").getString("token").split("\\.")[1])));
        assertEquals(1, v1Payload.getInt("v"));
    }

    @Test
    public void invalidLicensesAreRejected() throws Exception {
        JSONObject lic = Fixtures.obj("licenses.json");
        String machine = lic.getString("machineId");
        long now = System.currentTimeMillis();
        try (PauPackage p = PauPackage.open(Fixtures.file("course.pau")); PauPackage p2 = PauPackage.open(Fixtures.file("course-v2.pau"))) {
            LicenseToken.PackageInfo info = LicenseToken.PackageInfo.of(p);

            LicenseToken other = LicenseToken.parse(lic.getJSONObject("otherMachine").getString("token"), Fixtures.publisher());
            assertTrue(other.problem(info, machine, now, false).reason.contains("registered to another device (HW-000000000000)"));

            LicenseToken expired = LicenseToken.parse(lic.getJSONObject("expired").getString("token"), Fixtures.publisher());
            assertEquals(LicenseToken.EXPIRED, expired.problem(info, machine, now, false).state);

            LicenseToken future = LicenseToken.parse(lic.getJSONObject("future").getString("token"), Fixtures.publisher());
            assertNull(future.problem(info, machine, now, false));
            assertTrue(future.problem(info, machine, now, true).reason.contains("clock"));

            LicenseToken unbound = LicenseToken.parse(lic.getJSONObject("unbound").getString("token"), Fixtures.publisher());
            assertTrue(unbound.problem(info, machine, now, false).reason.contains("not bound to a device"));

            // A license for version 1 does not open version 2, and vice versa.
            LicenseToken good = LicenseToken.parse(lic.getJSONObject("good").getString("token"), Fixtures.publisher());
            assertTrue(good.problem(LicenseToken.PackageInfo.of(p2), machine, now, false).reason.contains("another version"));
            LicenseToken v2 = LicenseToken.parse(lic.getJSONObject("forV2").getString("token"), Fixtures.publisher());
            assertNull(v2.problem(LicenseToken.PackageInfo.of(p2), machine, now, false));
            assertEquals(lic.getString("v2CekHex"), Bytes.hex(v2.unwrapKey(lic.getJSONObject("forV2").getString("number"))));

            // Signed by an untrusted publisher.
            String m = failure(() -> LicenseToken.parse(lic.getJSONObject("otherPublisher").getString("token"), Fixtures.publisher()));
            assertTrue(m, m.contains("untrusted publisher"));
            // Trusted, but not the publisher of this package.
            LicenseToken stranger = LicenseToken.parse(lic.getJSONObject("otherPublisher").getString("token"), Fixtures.bothPublishers());
            assertTrue(stranger.problem(info, machine, now, false).reason.contains("different publisher"));

            // Garbage and modified tokens.
            assertEquals("This is not a course license QR code.", failure(() -> LicenseToken.parse("hello", Fixtures.publisher())));
            String token = lic.getJSONObject("good").getString("token");
            String[] parts = token.split("\\.");
            JSONObject payload = new JSONObject(Bytes.utf8(Bytes.fromBase64(parts[1])));
            payload.put("b", "HW-111111111111");
            String forged = parts[0] + "." + Bytes.base64url(Bytes.utf8(payload.toString())) + "." + parts[2];
            m = failure(() -> LicenseToken.parse(forged, Fixtures.publisher()));
            assertTrue(m, m.contains("signature is invalid"));
        }
    }

    @Test
    public void generatorLicensesNeedAValidCertificate() throws Exception {
        JSONObject lic = Fixtures.obj("licenses.json");
        String machine = lic.getString("machineId");
        try (PauPackage p = PauPackage.open(Fixtures.file("course.pau"))) {
            JSONObject d = lic.getJSONObject("delegated");
            assertTrue(d.getString("token").startsWith("SLSP2."));
            LicenseToken t = LicenseToken.parse(d.getString("token"), Fixtures.publisher());
            assertEquals("QR License Generator", t.issuerName);
            assertEquals(Fixtures.obj("publisher.json").getString("fingerprint"), t.publisherFingerprint);
            assertNull(t.problem(LicenseToken.PackageInfo.of(p), machine, System.currentTimeMillis(), false));
            assertEquals(lic.getString("cekHex"), Bytes.hex(t.unwrapKey(d.getString("number"))));
            String m = failure(() -> LicenseToken.parse(lic.getJSONObject("delegatedExpiredCert").getString("token"), Fixtures.publisher()));
            assertTrue(m, m.contains("certificate has expired"));
            m = failure(() -> LicenseToken.parse(lic.getJSONObject("delegatedOtherCourse").getString("token"), Fixtures.publisher()));
            assertTrue(m, m.contains("not authorised"));
            m = failure(() -> LicenseToken.parse(lic.getJSONObject("delegatedStranger").getString("token"), Fixtures.publisher()));
            assertTrue(m, m.contains("untrusted publisher"));
            // Swapping the issuer signature for another certified key's signature is detected.
            String[] a = d.getString("token").split("\\.");
            String[] b = lic.getJSONObject("delegatedOtherCourse").getString("token").split("\\.");
            m = failure(() -> LicenseToken.parse(a[0] + "." + a[1] + "." + b[2] + "." + a[3] + "." + a[4], Fixtures.publisher()));
            assertTrue(m, m.contains("signature"));
        }
    }

    @Test
    public void strangerPackageHasItsOwnFingerprint() throws Exception {
        try (PauPackage p = PauPackage.open(Fixtures.file("stranger.pau"))) {
            assertEquals(Fixtures.obj("publisher.json").getString("strangerFingerprint"), p.publisherFingerprint);
        }
    }

    /** SLSP3 (compact QR) texts made by the reference expand to the exact SLSP1 / SLSP2 tokens; damaged ones are refused. */
    @Test
    public void compactLicenseTokensExpandExactly() throws Exception {
        JSONObject lic = Fixtures.obj("licenses.json");
        int n = 0;
        for (java.util.Iterator<String> it = lic.keys(); it.hasNext(); ) {
            Object o = lic.get(it.next());
            if (!(o instanceof JSONObject) || !((JSONObject) o).has("compact")) continue;
            JSONObject l = (JSONObject) o;
            assertTrue(l.getString("compact").startsWith("SLSP3."));
            assertEquals(l.getString("token"), LicenseCompact.expand(l.getString("compact")));
            assertEquals(l.getString("token"), LicenseCompact.expand("  " + l.getString("compact") + "\n"));
            n++;
        }
        assertTrue("compact fixtures: " + n, n >= 15);
        // Classic tokens pass through unchanged.
        assertEquals(lic.getJSONObject("good").getString("token"), LicenseCompact.expand(lic.getJSONObject("good").getString("token")));
        // The expanded token verifies like the original.
        java.util.List<LicenseToken.TrustedKey> trusted = Fixtures.publisher();
        assertEquals(LicenseToken.parse(lic.getJSONObject("qrOnlyDelegated").getString("token"), trusted).licenseId, LicenseToken.parse(lic.getJSONObject("qrOnlyDelegated").getString("compact"), trusted).licenseId);
        org.json.JSONArray bad = lic.getJSONArray("compactDamaged");
        for (int i = 0; i < bad.length() - 1; i++) {
            final String t = bad.getString(i);
            assertEquals(t, LicenseCompact.DAMAGED, failure(() -> LicenseCompact.expand(t)));
        }
        assertEquals("Unsupported license version.", failure(() -> LicenseCompact.expand(bad.getString(bad.length() - 1))));
    }
}
