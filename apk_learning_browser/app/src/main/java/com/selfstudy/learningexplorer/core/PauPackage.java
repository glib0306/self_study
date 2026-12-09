package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.Inflater;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * Reader for .pau course packages, format version 1. The normative definition
 * is problem_editor/shared/pau.ts; this is its Java counterpart.
 *
 * Opening a package verifies, in order: the header signature (ECDSA P-256 /
 * SHA-256 over the exact header.json bytes, with the public key embedded in
 * the header whose SHA-256 must equal the declared fingerprint), then the
 * SHA-256 of every stored entry against the header, with no unlisted entries.
 * Whether the publisher key is trusted is decided by the caller. Decryption
 * checks the GCM tag of each entry.
 */
public final class PauPackage implements Closeable {
    public static final String HEADER = "header.json";
    public static final String SIGNATURE = "header.sig";
    public static final String COURSE = "content/course.bin";
    public static final String ASSET_PREFIX = "content/assets/";
    private static final long MAX_HEADER = 8L * 1024 * 1024;
    private static final long MAX_ENTRY = 1024L * 1024 * 1024;

    public static final class Entry {
        public final String path;
        public final String kind;
        public final String assetId;
        public final long plainSize;
        public final boolean deflate;
        public final String sha256;

        Entry(JSONObject o) throws JSONException {
            path = o.getString("path");
            kind = o.getString("kind");
            assetId = o.isNull("assetId") ? null : o.optString("assetId", null);
            plainSize = o.getLong("plainSize");
            deflate = "deflate".equals(o.getString("compression"));
            sha256 = o.getString("sha256").toLowerCase();
        }
    }

    public final File file;
    public final byte[] headerBytes;
    public final JSONObject header;
    public final String packageId;
    public final String courseId;
    public final String courseTitle;
    public final long version;
    public final String keyId;
    public final String publisherFingerprint;
    public final byte[] publisherKey;
    public final Map<String, Entry> entries;
    private final ZipFile zip;

    private PauPackage(File file, ZipFile zip, byte[] headerBytes, JSONObject header) throws JSONException {
        this.file = file;
        this.zip = zip;
        this.headerBytes = headerBytes;
        this.header = header;
        packageId = header.getString("packageId");
        JSONObject course = header.getJSONObject("course");
        courseId = course.getString("id");
        courseTitle = course.getString("title");
        version = course.getLong("version");
        keyId = header.getJSONObject("encryption").getString("keyId");
        JSONObject pub = header.getJSONObject("publisher");
        publisherFingerprint = pub.getString("keyFingerprint").toLowerCase();
        publisherKey = Bytes.fromBase64(pub.getString("publicKey"));
        Map<String, Entry> map = new HashMap<>();
        JSONArray list = header.getJSONArray("entries");
        for (int i = 0; i < list.length(); i++) {
            Entry e = new Entry(list.getJSONObject(i));
            map.put(e.path, e);
        }
        entries = map;
    }

    /** "1.2.3" from the editor's numeric version (major * 1e6 + minor * 1e3 + patch). */
    public static String versionLabel(long version) {
        return (version / 1000000) + "." + ((version / 1000) % 1000) + "." + (version % 1000);
    }

    /**
     * Opens and fully verifies a package file. Throws {@link UserException}
     * with a message for the student when the file is not a valid, untampered
     * package.
     */
    public static PauPackage open(File file) throws UserException {
        ZipFile zip;
        try {
            zip = new ZipFile(file);
        } catch (IOException e) {
            throw new UserException("The file is not a valid .pau package.");
        }
        try {
            Set<String> names = new HashSet<>();
            Enumeration<? extends ZipEntry> en = zip.entries();
            while (en.hasMoreElements()) {
                String n = en.nextElement().getName();
                if (!names.add(n)) throw new UserException("The package contains duplicate entries.");
            }
            if (!names.contains(HEADER) || !names.contains(SIGNATURE)) throw new UserException("This is not a .pau course package (header missing).");
            byte[] headerBytes = read(zip, HEADER, MAX_HEADER);
            byte[] sig = read(zip, SIGNATURE, 1024);
            JSONObject header;
            try {
                header = new JSONObject(Bytes.utf8(headerBytes));
            } catch (JSONException e) {
                throw new UserException("The package header is damaged.");
            }
            if (!"pau".equals(header.optString("format"))) throw new UserException("This is not a .pau course package.");
            if (header.optInt("formatVersion", 0) != 1) throw new UserException("This package format version is not supported. Update Learning Explorer.");
            PauPackage pkg;
            try {
                pkg = new PauPackage(file, zip, headerBytes, header);
                if (!"AES-256-GCM".equals(header.getJSONObject("encryption").getString("algorithm"))) throw new UserException("Unsupported package encryption.");
                if (!"ECDSA-P256-SHA256".equals(header.getJSONObject("publisher").getString("algorithm"))) throw new UserException("Unsupported package signature.");
            } catch (JSONException e) {
                throw new UserException("The package header is incomplete.");
            }
            if (!Bytes.sha256Hex(pkg.publisherKey).equals(pkg.publisherFingerprint)) throw new UserException("Integrity check failed: the publisher key does not match its fingerprint.");
            if (!verifySignature(headerBytes, sig, pkg.publisherKey)) throw new UserException("Integrity check failed: the package signature is invalid.");
            if (!pkg.entries.containsKey(COURSE)) throw new UserException("The package has no course content.");
            for (String n : names) {
                if (n.equals(HEADER) || n.equals(SIGNATURE)) continue;
                if (!pkg.entries.containsKey(n)) throw new UserException("Integrity check failed: unexpected file " + n + " in the package.");
            }
            for (Entry e : pkg.entries.values()) {
                if (!names.contains(e.path)) throw new UserException("Integrity check failed: " + e.path + " is missing.");
                if (!hashMatches(zip, e)) throw new UserException("Integrity check failed: " + e.path + " was modified.");
            }
            return pkg;
        } catch (UserException e) {
            closeQuietly(zip);
            throw e;
        } catch (IOException e) {
            closeQuietly(zip);
            throw new UserException("The package archive is damaged.");
        } catch (RuntimeException e) {
            closeQuietly(zip);
            throw new UserException("The package could not be read.");
        }
    }

    public static boolean verifySignature(byte[] data, byte[] signature, byte[] publicKeyDer) {
        try {
            PublicKey key = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(publicKeyDer));
            Signature s = Signature.getInstance("SHA256withECDSA");
            s.initVerify(key);
            s.update(data);
            return s.verify(signature);
        } catch (Exception e) {
            return false;
        }
    }

    /** True when the bytes are an EC (P-256) public key in SPKI DER form. */
    public static boolean verifySignatureKeyLooksValid(byte[] publicKeyDer) {
        try {
            PublicKey k = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(publicKeyDer));
            return k instanceof java.security.interfaces.ECPublicKey && ((java.security.interfaces.ECPublicKey) k).getParams().getCurve().getField().getFieldSize() == 256;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean hashMatches(ZipFile zip, Entry e) throws IOException {
        ZipEntry ze = zip.getEntry(e.path);
        java.security.MessageDigest md;
        try {
            md = java.security.MessageDigest.getInstance("SHA-256");
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
        InputStream in = zip.getInputStream(ze);
        try {
            byte[] buf = new byte[65536];
            int n;
            long total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_ENTRY) return false;
                md.update(buf, 0, n);
            }
        } finally {
            in.close();
        }
        return Bytes.hex(md.digest()).equals(e.sha256);
    }

    private static byte[] read(ZipFile zip, String name, long max) throws IOException {
        ZipEntry ze = zip.getEntry(name);
        InputStream in = zip.getInputStream(ze);
        try {
            return Bytes.readAll(in, max);
        } finally {
            in.close();
        }
    }

    public static String aad(String courseId, long version, String entryPath) {
        return "pau/1|" + courseId + "|" + version + "|" + entryPath;
    }

    /** Decrypts (and inflates) one entry with the content key. */
    public byte[] decryptEntry(String path, byte[] cek) throws UserException {
        Entry e = entries.get(path);
        if (e == null) throw new UserException("Package entry missing: " + path);
        byte[] stored;
        try {
            stored = read(zip, path, MAX_ENTRY);
        } catch (IOException ex) {
            throw new UserException("Cannot read package entry " + path);
        }
        // Re-check the hash: the file may have changed since it was verified.
        if (!Bytes.sha256Hex(stored).equals(e.sha256)) throw new UserException("Integrity check failed: " + path + " was modified.");
        byte[] plain;
        try {
            plain = AesGcm.decrypt(stored, cek, Bytes.utf8(aad(courseId, version, path)));
        } catch (AesGcm.AuthException ex) {
            throw new UserException(ex.getMessage());
        }
        return e.deflate ? inflateRaw(plain, e.plainSize) : plain;
    }

    public JSONObject decryptCourse(byte[] cek) throws UserException {
        byte[] json = decryptEntry(COURSE, cek);
        try {
            JSONObject doc = new JSONObject(Bytes.utf8(json));
            if (!courseId.equals(doc.getJSONObject("course").getString("id"))) throw new UserException("The course content does not match the package header.");
            return doc;
        } catch (JSONException ex) {
            throw new UserException("The course content is damaged.");
        }
    }

    public byte[] decryptAsset(String assetId, byte[] cek) throws UserException {
        return decryptEntry(ASSET_PREFIX + assetId + ".bin", cek);
    }

    public boolean hasAsset(String assetId) {
        return entries.containsKey(ASSET_PREFIX + assetId + ".bin");
    }

    public List<Entry> assetEntries() {
        List<Entry> out = new ArrayList<>();
        for (Entry e : entries.values()) if ("asset".equals(e.kind)) out.add(e);
        return out;
    }

    static byte[] inflateRaw(byte[] data, long expected) throws UserException {
        if (expected < 0 || expected > MAX_ENTRY) throw new UserException("Package data is corrupt (decompression failed).");
        Inflater inf = new Inflater(true);
        try {
            // Raw inflate needs one extra dummy byte at the end on some platforms.
            inf.setInput(Bytes.concat(data, new byte[1]));
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.min(expected, 64L * 1024 * 1024));
            byte[] buf = new byte[65536];
            while (!inf.finished()) {
                int n = inf.inflate(buf);
                if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break;
                out.write(buf, 0, n);
                if (out.size() > expected) throw new UserException("Package data is corrupt (decompression failed).");
            }
            if (out.size() != expected) throw new UserException("Package data is corrupt (decompression failed).");
            return out.toByteArray();
        } catch (java.util.zip.DataFormatException e) {
            throw new UserException("Package data is corrupt (decompression failed).");
        } finally {
            inf.end();
        }
    }

    @Override
    public void close() {
        closeQuietly(zip);
    }

    private static void closeQuietly(ZipFile z) {
        try {
            z.close();
        } catch (IOException ignored) {
            // nothing to do
        }
    }
}
