package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Course list (.pcs) of the QR License Number Generator, the same format as
 * QR_license_generator/shared/catalog.ts: the generator lists the course
 * packages it sells; the app shows them, installs the ones the student
 * chooses, and from then on accepts that generator's licenses for exactly
 * those packages.
 *
 * File: {"format":"slsp-course-catalog","formatVersion":1,"body":"&lt;Base64 of
 * the UTF-8 JSON body&gt;","signature":"&lt;Base64 DER ECDSA P-256 SHA-256 over
 * the body bytes&gt;"}. The body names the generator key (SPKI DER, Base64)
 * and its SHA-256 fingerprint; the signature is checked with that key.
 */
public final class CourseCatalog {
    public static final String FORMAT = "slsp-course-catalog";
    public static final int FORMAT_VERSION = 1;
    public static final long MAX_BYTES = 4L * 1024 * 1024;
    private static final Pattern ID = Pattern.compile("^[A-Za-z0-9_-]{1,64}$");
    private static final Pattern HEX64 = Pattern.compile("^[0-9a-f]{64}$");

    /** One listed course package. */
    public static final class Course {
        public final String packageId;
        public final String courseId;
        public final String title;
        public final String code;
        public final long version;
        public final String versionLabel;
        public final String fileName;
        public final long size;
        public final String headerSha256;
        public final String publisherFingerprint;
        /** Null when the generator set no price. */
        public final Double price;
        public final String currency;

        public Course(String packageId, String courseId, String title, String code, long version, String versionLabel, String fileName, long size,
                      String headerSha256, String publisherFingerprint, Double price, String currency) {
            this.packageId = packageId;
            this.courseId = courseId;
            this.title = title;
            this.code = code;
            this.version = version;
            this.versionLabel = versionLabel;
            this.fileName = fileName;
            this.size = size;
            this.headerSha256 = headerSha256;
            this.publisherFingerprint = publisherFingerprint;
            this.price = price;
            this.currency = currency;
        }
    }

    public final String issuerName;
    /** The generator's ECDSA P-256 public key (SPKI DER). */
    public final byte[] issuerKey;
    public final String issuerFingerprint;
    public final List<Course> courses;

    private CourseCatalog(String issuerName, byte[] issuerKey, String issuerFingerprint, List<Course> courses) {
        this.issuerName = issuerName;
        this.issuerKey = issuerKey;
        this.issuerFingerprint = issuerFingerprint;
        this.courses = Collections.unmodifiableList(courses);
    }

    private static String clip(String s, int max) {
        return s == null ? "" : s.length() > max ? s.substring(0, max) : s;
    }

    /** Reads and verifies a course list. Throws with a message for the student when it is not a genuine list. */
    public static CourseCatalog parse(String text) throws UserException {
        JSONObject file;
        byte[] bodyBytes;
        byte[] signature;
        JSONObject body;
        try {
            file = new JSONObject(text);
            if (!(file.opt("body") instanceof String) || !(file.opt("signature") instanceof String)) throw new UserException(notAList());
            bodyBytes = Bytes.fromBase64(file.getString("body"));
            signature = Bytes.fromBase64(file.getString("signature"));
            body = new JSONObject(Bytes.utf8(bodyBytes));
        } catch (UserException e) {
            throw e;
        } catch (Exception e) {
            throw new UserException(notAList());
        }
        if (!FORMAT.equals(body.optString("format"))) throw new UserException(notAList());
        if (body.optInt("formatVersion", -1) != FORMAT_VERSION)
            throw new UserException("Unsupported course list version " + body.opt("formatVersion") + ". Please update Learning Explorer.");
        byte[] key;
        try {
            key = Bytes.fromBase64(body.optString("issuerKey", ""));
        } catch (IllegalArgumentException e) {
            throw new UserException("The course list is damaged (generator key mismatch).");
        }
        String fp = Bytes.sha256Hex(key);
        if (!fp.equals(body.optString("issuerFingerprint", "").toLowerCase(java.util.Locale.ROOT)) || !PauPackage.verifySignatureKeyLooksValid(key))
            throw new UserException("The course list is damaged (generator key mismatch).");
        if (!PauPackage.verifySignature(bodyBytes, signature, key)) throw new UserException("The course list signature is invalid (the file was modified or damaged).");
        List<Course> out = new ArrayList<>();
        JSONArray list = body.optJSONArray("courses");
        for (int i = 0; list != null && i < list.length(); i++) {
            JSONObject c = list.optJSONObject(i);
            if (c == null || !ID.matcher(c.optString("packageId")).matches() || !ID.matcher(c.optString("courseId")).matches()
                || !HEX64.matcher(c.optString("headerSha256")).matches() || !(c.opt("version") instanceof Number))
                throw new UserException("The course list contains an invalid course entry.");
            Object price = c.opt("price");
            String name = c.optString("fileName", "");
            name = name.substring(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
            out.add(new Course(c.optString("packageId"), c.optString("courseId"), clip(c.optString("title"), 200), clip(c.optString("code"), 50),
                c.optLong("version"), clip(c.optString("versionLabel"), 30), name, c.optLong("size", 0), c.optString("headerSha256"),
                c.optString("publisherFingerprint", "").toLowerCase(java.util.Locale.ROOT),
                price instanceof Number && !Double.isNaN(((Number) price).doubleValue()) ? ((Number) price).doubleValue() : null, clip(c.optString("currency"), 8)));
        }
        String name = clip(body.optString("issuerName", ""), 100);
        return new CourseCatalog(name.isEmpty() ? "QR License Number Generator" : name, key, fp, out);
    }

    private static String notAList() {
        return "This is not a course list (.pcs) of the QR License Number Generator.";
    }

    /**
     * SHA-256 (hex) of the signed header of a .pau read from a stream, without
     * copying the package: the header is the container's first entry. Null when
     * the stream is not a package. Only identifies the file; the import still
     * verifies the whole package.
     */
    public static String headerSha256(InputStream in) {
        try {
            ZipInputStream z = new ZipInputStream(in);
            ZipEntry e;
            while ((e = z.getNextEntry()) != null) {
                if (PauPackage.HEADER.equals(e.getName())) return Bytes.sha256Hex(Bytes.readAll(z, 8L * 1024 * 1024));
            }
            return null;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }
}
