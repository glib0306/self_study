package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/** Byte-level compatibility with the Node implementation (fixtures from tools/make-test-fixtures.js). */
public class CryptoTest {
    @After
    public void reset() {
        AesGcm.usePlatform = true;
    }

    @Test
    public void base64RoundTrip() {
        for (int n = 0; n < 40; n++) {
            byte[] b = Bytes.random(n);
            assertArrayEquals(b, Bytes.fromBase64(Bytes.base64(b)));
            assertArrayEquals(b, Bytes.fromBase64(Bytes.base64url(b)));
            assertFalse(Bytes.base64url(b).contains("="));
        }
        assertEquals("aGVsbG8=", Bytes.base64(Bytes.utf8("hello")));
    }

    @Test
    public void scryptMatchesNode() throws Exception {
        JSONArray v = Fixtures.arr("scrypt.json");
        for (int i = 0; i < v.length(); i++) {
            JSONObject c = v.getJSONObject(i);
            byte[] out = Scrypt.derive(Bytes.utf8(c.getString("password")), Bytes.utf8(c.getString("salt")), c.getInt("N"), c.getInt("r"), c.getInt("p"), c.getInt("len"));
            assertEquals(c.getString("hex"), Bytes.hex(out));
        }
    }

    private void gcmVectors() throws Exception {
        JSONArray v = Fixtures.arr("gcm.json");
        for (int i = 0; i < v.length(); i++) {
            JSONObject c = v.getJSONObject(i);
            byte[] key = Fixtures.unhex(c.getString("key"));
            byte[] aad = Bytes.utf8(c.getString("aad"));
            byte[] data = Fixtures.unhex(c.getString("data"));
            assertEquals(c.getString("plain"), Bytes.hex(AesGcm.decrypt(data, key, aad)));
            // Tampering with any part is detected.
            byte[] bad = data.clone();
            bad[bad.length - 1] ^= 1;
            try {
                AesGcm.decrypt(bad, key, aad);
                fail("tampered tag accepted");
            } catch (AesGcm.AuthException expected) {
                // ok
            }
            try {
                AesGcm.decrypt(data, key, Bytes.utf8(c.getString("aad") + "x"));
                fail("wrong AAD accepted");
            } catch (AesGcm.AuthException expected) {
                // ok
            }
            // Own encryption round-trips.
            byte[] plain = Fixtures.unhex(c.getString("plain"));
            assertArrayEquals(plain, AesGcm.decrypt(AesGcm.encrypt(plain, key, aad), key, aad));
        }
    }

    @Test
    public void gcmPlatformMatchesNode() throws Exception {
        AesGcm.usePlatform = true;
        gcmVectors();
    }

    @Test
    public void gcmSoftwareFallbackMatchesNode() throws Exception {
        AesGcm.usePlatform = false;
        gcmVectors();
        // Cross-check: software encryption decrypts with the platform cipher.
        byte[] key = Bytes.random(32);
        byte[] plain = Bytes.random(1000);
        byte[] aad = Bytes.utf8("aad");
        byte[] soft = AesGcm.encrypt(plain, key, aad);
        AesGcm.usePlatform = true;
        assertArrayEquals(plain, AesGcm.decrypt(soft, key, aad));
    }

    @Test
    public void passwordsInteroperateWithWindows() throws Exception {
        JSONObject p = Fixtures.obj("passwords.json");
        assertTrue(Passwords.verify(p.getString("password"), p.getString("hash")));
        assertFalse(Passwords.verify("Learn12346", p.getString("hash")));
        String own = Passwords.hash("Abc12345");
        assertTrue(Passwords.verify("Abc12345", own));
        assertFalse(Passwords.verify("abc12345", own));
        try {
            Passwords.validate("abcdef");
            fail("password without digits accepted");
        } catch (UserException expected) {
            // ok
        }
    }

    @Test
    public void deviceIdMatchesWindows() throws Exception {
        JSONArray v = Fixtures.arr("machine.json");
        for (int i = 0; i < v.length(); i++) assertEquals(v.getJSONObject(i).getString("id"), DeviceId.fromSeed(v.getJSONObject(i).getString("seed")));
        assertTrue(LicenseToken.MACHINE_ID.matcher(DeviceId.fromSeed("x")).matches());
    }

    @Test
    public void isoDates() {
        assertEquals(0L, LicenseToken.parseIso("1970-01-01T00:00:00.000Z").getTime());
        assertEquals(1000L, LicenseToken.parseIso("1970-01-01T00:00:01Z").getTime());
        assertEquals(0L, LicenseToken.parseIso("1970-01-01T01:00:00+01:00").getTime());
        assertEquals(null, LicenseToken.parseIso("not a date"));
    }
}
