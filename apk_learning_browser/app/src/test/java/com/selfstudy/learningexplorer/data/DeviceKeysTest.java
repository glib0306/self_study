package com.selfstudy.learningexplorer.data;

import android.content.Context;

import androidx.test.core.app.ApplicationProvider;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.DeviceKeys;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.URL;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * Device keys (shared/license.ts "Device keys"): the per-installation key
 * pairs, SLSP-REQ2 purchase requests (cross-checked with requests built by the
 * Windows reference) and version 3 licenses encrypted to a device key, issued
 * by the reference code to the fixed key pairs of tools/make-test-fixtures.js.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 17, manifest = Config.NONE, application = android.app.Application.class)
public class DeviceKeysTest {
    private Context context;
    private Store store;
    private JSONObject lic;
    private JSONObject dk;
    private String courseId;

    private static File fixture(String name) throws Exception {
        URL u = DeviceKeysTest.class.getClassLoader().getResource("fixtures/" + name);
        assertNotNull("missing fixture " + name + " (run node tools/make-test-fixtures.js)", u);
        return new File(u.toURI());
    }

    private static JSONObject json(String name) throws Exception {
        try (InputStream in = new FileInputStream(fixture(name))) {
            return new JSONObject(Bytes.utf8(Bytes.readAll(in, 1 << 24)));
        }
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
        dk = json("device-keys.json");
        courseId = json("course-expected.json").getString("courseId");
        openStore();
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

    /** Stores a fixture key set as this installation's keys, the way the app stores its own. */
    private void useFixtureKeys(String which) throws Exception {
        store.db.setSetting("deviceKeys", store.secrets.protect(Bytes.utf8(dk.getJSONObject(which).toString())));
        store.licenses.forgetDeviceKeysForTests();
    }

    private String token(String which) throws Exception {
        return lic.getJSONObject(which).getString("token");
    }

    /* ---------------- core ---------------- */

    @Test
    public void hkdfMatchesReference() throws Exception {
        JSONObject h = dk.getJSONObject("hkdf");
        assertEquals(h.getString("out"), Bytes.hex(DeviceKeys.hkdf32(unhex(h.getString("ikm")), h.getString("salt"), h.getString("info"))));
    }

    @Test
    public void keysSerializeAndParse() throws Exception {
        DeviceKeys k = DeviceKeys.generate();
        assertEquals(65, k.encPublic.length);
        assertEquals(4, k.encPublic[0]);
        assertEquals(65, k.signPublic.length);
        DeviceKeys back = DeviceKeys.parse(k.serialize());
        assertArrayEquals(k.encPublic, back.encPublic);
        assertArrayEquals(k.signPublic, back.signPublic);
        assertEquals(32, k.fingerprint().length());
        byte[] msg = Bytes.utf8("hello");
        assertTrue(DeviceKeys.verify(msg, back.sign(msg), k.signPublic));
        assertFalse(DeviceKeys.verify(Bytes.utf8("hellO"), k.sign(msg), k.signPublic));
        // Keys written by the fixture script (PKCS#8 from Node) are read, and their fingerprint is the reference one.
        assertEquals(dk.getString("fingerprint"), DeviceKeys.parse(Bytes.utf8(dk.getJSONObject("device").toString())).fingerprint());
        // Public halves that do not belong to the private halves are refused.
        JSONObject mixed = new JSONObject(dk.getJSONObject("device").toString()).put("eq", dk.getJSONObject("otherInstallation").getString("eq"));
        assertEquals(DeviceKeys.DAMAGED, failure(() -> DeviceKeys.parse(Bytes.utf8(mixed.toString()))));
        JSONObject mixedSign = new JSONObject(dk.getJSONObject("device").toString()).put("sq", dk.getJSONObject("otherInstallation").getString("sq"));
        assertEquals(DeviceKeys.DAMAGED, failure(() -> DeviceKeys.parse(Bytes.utf8(mixedSign.toString()))));
        assertEquals(DeviceKeys.DAMAGED, failure(() -> DeviceKeys.parse(Bytes.utf8("{\"v\":2}"))));
    }

    @Test
    public void referencePurchaseRequestVerifies() throws Exception {
        // Built by pauCrypto.ts buildPurchaseRequest with the fixture keys; read with the same rules as readPurchaseRequest.
        DeviceKeys.Request r = DeviceKeys.readPurchaseRequest(dk.getString("requestFile"));
        assertEquals(dk.getString("request"), r.code);
        assertEquals(2, r.body.getInt("v"));
        assertEquals(lic.getString("machineId"), r.body.getString("m"));
        assertEquals(courseId, r.body.getString("c"));
        assertEquals("lic-rebind-0001", r.body.getString("r"));
        DeviceKeys fixtureKeys = DeviceKeys.parse(Bytes.utf8(dk.getJSONObject("device").toString()));
        assertArrayEquals(fixtureKeys.encPublic, r.encKey);
        assertArrayEquals(fixtureKeys.signPublic, r.signKey);
        assertTrue(failure(() -> DeviceKeys.readPurchaseRequest(dk.getString("requestTampered"))).contains("signature is invalid"));
        assertTrue(failure(() -> DeviceKeys.readPurchaseRequest("SLSP-REQ1.eyJ2IjoxfQ")).contains("older Learning Explorer"));
        assertTrue(failure(() -> DeviceKeys.readPurchaseRequest("hello")).contains("not a valid license request"));
    }

    /* ---------------- installation keys and purchase requests ---------------- */

    @Test
    public void deviceKeysAreCreatedOnceAndStoredProtected() throws Exception {
        assertEquals(null, store.db.setting("deviceKeys"));
        DeviceKeys k = store.licenses.deviceKeys();
        String stored = store.db.setting("deviceKeys");
        assertTrue(stored.startsWith("v1:"));
        assertFalse(stored.contains(Bytes.base64(k.encPrivate.getEncoded())));
        assertFalse(stored.contains(Bytes.base64(k.signPublic)));
        assertTrue(store.licenses.deviceKeys() == k);
        // Reopened: the same keys are read back from protected storage.
        openStore();
        DeviceKeys again = store.licenses.deviceKeys();
        assertArrayEquals(k.encPublic, again.encPublic);
        assertArrayEquals(k.signPublic, again.signPublic);
        assertEquals(stored, store.db.setting("deviceKeys"));
        // Unreadable stored keys are replaced by new ones.
        store.db.setSetting("deviceKeys", "v1:AAAA");
        store.licenses.forgetDeviceKeysForTests();
        DeviceKeys fresh = store.licenses.deviceKeys();
        assertFalse(Bytes.equal(k.encPublic, fresh.encPublic));
        assertTrue(store.db.rows("SELECT action FROM audit_log").toString().contains("device_keys_replaced"));
    }

    @Test
    public void purchaseRequestIsSignedReq2() throws Exception {
        store.accounts.register("student1", "Alex Student", "Learn12345");
        installCourse();
        String code = store.licenses.purchaseRequest(courseId, null);
        assertTrue(code, code.startsWith("SLSP-REQ2."));
        assertEquals(3, code.split("\\.").length);
        DeviceKeys.Request r = DeviceKeys.readPurchaseRequest(code);
        assertEquals(code, r.code);
        JSONObject b = r.body;
        assertEquals(2, b.getInt("v"));
        assertEquals(courseId, b.getString("c"));
        assertEquals(json("course-expected.json").getString("packageId"), b.getString("p"));
        assertEquals(store.deviceId, b.getString("m"));
        assertTrue(b.getString("t").length() > 0 && b.getString("t").length() <= 60);
        assertNotNull(LicenseToken.parseIso(b.getString("at")));
        assertFalse(b.has("r"));
        DeviceKeys k = store.licenses.deviceKeys();
        assertEquals(Bytes.base64url(k.encPublic), b.getString("ek"));
        assertEquals(Bytes.base64url(k.signPublic), b.getString("sk"));
        // The signature covers the exact JSON bytes.
        String[] parts = code.split("\\.");
        byte[] json = Bytes.fromBase64(parts[1]);
        assertTrue(DeviceKeys.verify(json, Bytes.fromBase64(parts[2]), k.signPublic));
        json[json.length - 2] ^= 1;
        assertFalse(DeviceKeys.verify(json, Bytes.fromBase64(parts[2]), k.signPublic));
        // Re-binding request and request file.
        String rebind = store.licenses.purchaseRequest(courseId, "lic-0001");
        assertEquals("lic-0001", DeviceKeys.readPurchaseRequest(rebind).body.getString("r"));
        String file = store.licenses.purchaseRequestFile(courseId, null);
        assertTrue(file.startsWith(store.deviceId + "\r\n"));
        assertNotNull(DeviceKeys.readPurchaseRequest(file));
        // For the cross-check with the TypeScript reader (pauCrypto.ts readPurchaseRequest).
        File out = new File("build/test-crosscheck");
        out.mkdirs();
        try (FileOutputStream o = new FileOutputStream(new File(out, "purchase-request.txt"))) {
            o.write(Bytes.utf8(file));
        }
    }

    /* ---------------- version 3 licenses ---------------- */

    @Test
    public void deviceKeyLicenseActivatesOnlyOnItsInstallation() throws Exception {
        store.accounts.register("student1", "Alex Student", "Learn12345");
        installCourse();
        // Before keys exist, or with this installation's own (other) keys: issued for another installation.
        assertTrue(store.licenses.inspect(token("deviceKey")).reason.contains("another installation"));
        store.licenses.deviceKeys();
        String msg = failure(() -> store.licenses.activate(token("deviceKey"), null));
        assertEquals(LicenseToken.OTHER_INSTALLATION, msg);
        assertEquals("This license was issued for another installation of Learning Explorer (for example before it was reinstalled). Send a new purchase request from this device.", msg);

        // With the keys the license was issued for.
        useFixtureKeys("device");
        Licenses.Info i = store.licenses.inspect(token("deviceKey"));
        assertFalse(i.needsNumber);
        assertEquals(LicenseToken.ACTIVE, i.state);
        Licenses.Info info = store.licenses.activate(token("deviceKey"), null);
        assertEquals(LicenseToken.ACTIVE, info.state);
        assertTrue(info.boundToThisDevice);
        assertEquals(null, info.maskedNumber);
        assertNotNull(store.library.load(courseId));
        assertFalse(store.db.rows("SELECT * FROM licenses").toString().contains(lic.getString("cekHex")));
        // A license of the same device issued for another installation's key is refused, by activation and by the unwrap itself.
        assertEquals(LicenseToken.OTHER_INSTALLATION, failure(() -> store.licenses.activate(token("deviceKeyOtherInstallation"), null)));
        LicenseToken other = LicenseToken.parse(token("deviceKeyOtherInstallation"), store.library.trustedKeys());
        assertEquals(LicenseToken.OTHER_INSTALLATION, failure(() -> other.unwrapKey(null, store.licenses.deviceKeys())));
        assertTrue(failure(() -> other.unwrapKey(null, null)).contains("needs the device keys"));

        // SLSP2 (QR License Generator) version 3 license.
        store.licenses.remove(info.id);
        store.library.lockAll();
        // Scanned as its compact SLSP3 QR; the classic SLSP2 text is what is stored.
        String compact = lic.getJSONObject("deviceKeyDelegated").getString("compact");
        assertTrue(compact.startsWith("SLSP3."));
        assertFalse(store.licenses.inspect(compact).needsNumber);
        assertEquals(LicenseToken.ACTIVE, store.licenses.activate(compact, "").state);
        assertTrue(store.db.rows("SELECT token FROM licenses").toString().contains(token("deviceKeyDelegated")));
        assertFalse(store.db.rows("SELECT token FROM licenses").toString().contains("SLSP3."));
        store.library.load(courseId);

        // After a reinstall (new keys) the stored license stops working.
        useFixtureKeys("otherInstallation");
        store.library.lockAll();
        assertEquals(LicenseToken.OTHER_INSTALLATION, store.licenses.status(courseId).reason);
        assertTrue(failure(() -> store.library.load(courseId)).contains("another installation"));
        // Older versions keep working.
        assertEquals(LicenseToken.ACTIVE, store.licenses.activate(token("qrOnly"), null).state);
        store.library.load(courseId);
    }

    @Test
    public void damagedDeviceKeyLicenseIsRejected() throws Exception {
        installCourse();
        useFixtureKeys("device");
        LicenseToken t = LicenseToken.parse(token("deviceKey"), store.library.trustedKeys());
        assertEquals(LicenseToken.VERSION_DEVICE_KEY, t.version);
        assertEquals(dk.getString("fingerprint"), t.deviceKeyFingerprint);
        byte[] key = t.unwrapKey(null, store.licenses.deviceKeys());
        assertEquals(lic.getString("cekHex"), Bytes.hex(key));
        // A wrapped key changed in transit fails GCM authentication.
        t.wrapped[t.wrapped.length - 1] ^= 1;
        assertTrue(failure(() -> t.unwrapKey(null, store.licenses.deviceKeys())).contains("cannot be opened"));
    }
}
