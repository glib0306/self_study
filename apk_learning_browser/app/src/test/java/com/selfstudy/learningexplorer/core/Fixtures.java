package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.InputStream;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Loads fixtures written by tools/make-test-fixtures.js from the Windows Learning Browser code. */
final class Fixtures {
    private Fixtures() {}

    static File file(String name) throws Exception {
        URL u = Fixtures.class.getClassLoader().getResource("fixtures/" + name);
        if (u == null) throw new IllegalStateException("Missing fixture " + name + " (run node tools/make-test-fixtures.js)");
        return new File(u.toURI());
    }

    static String text(String name) throws Exception {
        InputStream in = Fixtures.class.getClassLoader().getResourceAsStream("fixtures/" + name);
        try {
            return Bytes.utf8(Bytes.readAll(in, 64L * 1024 * 1024));
        } finally {
            in.close();
        }
    }

    static JSONObject obj(String name) throws Exception {
        return new JSONObject(text(name));
    }

    static JSONArray arr(String name) throws Exception {
        return new JSONArray(text(name));
    }

    static byte[] unhex(String s) {
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
        return b;
    }

    static List<LicenseToken.TrustedKey> publisher() throws Exception {
        JSONObject p = obj("publisher.json");
        return Collections.singletonList(new LicenseToken.TrustedKey(p.getString("fingerprint"), Bytes.fromBase64(p.getString("der"))));
    }

    static List<LicenseToken.TrustedKey> bothPublishers() throws Exception {
        JSONObject p = obj("publisher.json");
        List<LicenseToken.TrustedKey> out = new ArrayList<>(publisher());
        out.add(new LicenseToken.TrustedKey(p.getString("strangerFingerprint"), Bytes.fromBase64(p.getString("strangerDer"))));
        return out;
    }
}
