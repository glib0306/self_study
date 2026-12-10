package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.CourseCatalog;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.PauPackage;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Installed course packages (SRS 5.4, 7.2): import with integrity check,
 * publisher trust, and on-demand decryption of authorised content.
 *
 * Import is crash-safe ("handle interrupted imports", SRS 7.3): the source is
 * copied to a ".part" file in private storage, verified completely, and only
 * then renamed into place and recorded in one transaction. Leftover ".part"
 * files from an interrupted import are removed at the next start and reported.
 *
 * Decrypted course documents and assets stay in memory only, never on disk.
 */
public final class Library {
    public interface KeyProvider {
        byte[] contentKey(String courseId) throws UserException;
    }

    public static final class ImportResult {
        public String courseId;
        public String title;
        public String packageId;
        public boolean replaced;
        /** Set when the publisher is not trusted yet; the student confirms the fingerprint. */
        public String untrustedFingerprint;
    }

    public static final class Pkg {
        public String id;
        public String courseId;
        public String title;
        public long version;
        public String versionLabel;
        public String filePath;
        public long fileSize;
        public String publisherFp;
        public String importedAt;
        public JSONObject meta;
        /** SHA-256 of the signed header bytes (header_json holds them as UTF-8 text). */
        public String headerSha256;

        Pkg(ContentValues r) {
            id = r.getAsString("id");
            courseId = r.getAsString("course_id");
            title = r.getAsString("course_title");
            version = r.getAsLong("version");
            versionLabel = r.getAsString("version_label");
            filePath = r.getAsString("file_path");
            fileSize = r.getAsLong("file_size");
            publisherFp = r.getAsString("publisher_fp");
            importedAt = r.getAsString("imported_at");
            String h = r.getAsString("header_json");
            headerSha256 = h == null ? null : Bytes.sha256Hex(Bytes.utf8(h));
            try {
                meta = r.getAsString("meta_json") == null ? null : new JSONObject(r.getAsString("meta_json"));
            } catch (Exception e) {
                meta = null;
            }
        }
    }

    private static final String SELECT = "SELECT id, course_id, course_title, version, version_label, file_path, file_size, header_json, publisher_fp, meta_json, imported_at FROM packages";
    private static final long MAX_PACKAGE = 2L * 1024 * 1024 * 1024;

    private final Store store;
    private KeyProvider keys;
    private final Map<String, JSONObject> loaded = new LinkedHashMap<>();
    private final Map<String, byte[]> assetCache = new LinkedHashMap<String, byte[]>(16, 0.75f, true);
    private long assetBytes;
    private static final long ASSET_CACHE_MAX = 64L * 1024 * 1024;
    private String interruptedNotice;
    /** One import at a time (two imports of the same course would race for its file and row). */
    private final Object importLock = new Object();
    /**
     * Verified, open package files of loaded courses. Opening verifies every
     * hash of the whole file, so it is done once per course and not again for
     * every picture or video; each decrypted entry is still re-hashed
     * ({@link PauPackage#decryptEntry}).
     */
    private final Map<String, PauPackage> opened = new LinkedHashMap<>();

    Library(Store store) {
        this.store = store;
        File[] parts = store.coursesDir.listFiles();
        if (parts != null)
            for (File f : parts)
                if (f.getName().endsWith(".part")) {
                    interruptedNotice = "A course import was interrupted and has been discarded. Import the package again.";
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
    }

    void setKeys(KeyProvider keys) {
        this.keys = keys;
    }

    /** Message about an import that was interrupted before this start, once. */
    public String takeInterruptedNotice() {
        String n = interruptedNotice;
        interruptedNotice = null;
        return n;
    }

    /* ---------------- publishers ---------------- */

    public boolean isTrusted(String fingerprint) {
        return store.db.count("SELECT COUNT(*) FROM publishers WHERE fingerprint = ?", fingerprint) > 0;
    }

    public List<LicenseToken.TrustedKey> trustedKeys() {
        List<LicenseToken.TrustedKey> out = new ArrayList<>();
        for (ContentValues r : store.db.rows("SELECT fingerprint, der FROM publishers")) out.add(new LicenseToken.TrustedKey(r.getAsString("fingerprint"), Bytes.fromBase64(r.getAsString("der"))));
        return out;
    }

    public List<ContentValues> publishers() {
        return store.db.rows("SELECT fingerprint, name, source, trusted_at FROM publishers ORDER BY trusted_at");
    }

    /** Trusts the publisher of an installed package after the student compared the fingerprint. */
    public void trustPackagePublisher(String courseId) throws UserException {
        Pkg p = packageFor(courseId);
        try (PauPackage pau = PauPackage.open(new File(p.filePath))) {
            addPublisher(pau.publisherKey, p.title, "confirmed");
        }
    }

    private void addPublisher(byte[] der, String name, String source) {
        String fp = Bytes.sha256Hex(der);
        store.db.exec("INSERT OR IGNORE INTO publishers (fingerprint, name, der, source, trusted_at) VALUES (?, ?, ?, ?, ?)", fp, name, Bytes.base64(der), source, LicenseToken.isoNow());
        store.audit("trust_publisher", "publisher", fp, source);
    }

    /** Imports a publisher public key from a PEM file (SPKI, as exported by the Problem Editor). */
    public String importPublisherPem(String pem, String name) throws UserException {
        String body = pem == null ? "" : pem.replaceAll("-----(BEGIN|END) PUBLIC KEY-----", "").replaceAll("\\s+", "");
        byte[] der;
        try {
            der = Bytes.fromBase64(body);
        } catch (IllegalArgumentException e) {
            throw new UserException("The file is not a publisher public key (.pem).");
        }
        if (der.length < 60 || der.length > 200 || !PauPackage.verifySignatureKeyLooksValid(der)) throw new UserException("The file is not a publisher public key (.pem).");
        addPublisher(der, name == null || name.isEmpty() ? "Imported key" : name, "file");
        return Bytes.sha256Hex(der);
    }

    public void removePublisher(String fingerprint) {
        store.db.exec("DELETE FROM publishers WHERE fingerprint = ?", fingerprint);
        store.audit("remove_publisher", "publisher", fingerprint, null);
        lockAll();
    }

    /* ---------------- course lists (.pcs) ---------------- */

    /** A course of an imported course list, with what is installed on this device. */
    public static final class CatalogCourse {
        public String packageId;
        public String courseId;
        public String title;
        public String code;
        public String versionLabel;
        public String fileName;
        public long size;
        public String headerSha256;
        public Double price;
        public String currency;
        public String issuerName;
        /** "this" (this package is installed), "other" (another version) or null. */
        public String installed;
    }

    /** Result of installing one chosen course. */
    public static final class InstallOutcome {
        public String packageId;
        public String title;
        public boolean ok;
        public String message;
    }

    /** A .pau file the student can install from (a file in the walbong folder, a picked document). */
    public interface PackageSource {
        String name();

        long size();

        InputStream open() throws Exception;
    }

    /** The generator whose course list names exactly this package (id and header), when that generator is trusted. */
    public String catalogIssuer(String packageId, String headerSha256) {
        if (packageId == null || headerSha256 == null) return null;
        return store.db.scalar("SELECT c.issuer_fp FROM catalog_courses c JOIN publishers p ON p.fingerprint = c.issuer_fp WHERE c.package_id = ? AND c.header_sha256 = ?",
            packageId, headerSha256);
    }

    /** A package opens when its publisher is trusted or a trusted course list names it. */
    public boolean packageTrusted(Pkg p) {
        return isTrusted(p.publisherFp) || catalogIssuer(p.id, p.headerSha256) != null;
    }

    /**
     * Imports a course list: checks its signature, trusts the generator key and
     * remembers the listed courses (replacing that generator's earlier list).
     */
    public CourseCatalog importCatalog(String text) throws UserException {
        final CourseCatalog c = CourseCatalog.parse(text);
        try {
            store.db.tx(() -> {
                store.db.exec("INSERT OR REPLACE INTO publishers (fingerprint, name, der, source, trusted_at) VALUES (?, ?, ?, ?, ?)",
                    c.issuerFingerprint, c.issuerName + " (course list)", Bytes.base64(c.issuerKey), "file", LicenseToken.isoNow());
                store.db.exec("DELETE FROM catalog_courses WHERE issuer_fp = ?", c.issuerFingerprint);
                for (CourseCatalog.Course x : c.courses)
                    store.db.exec("INSERT OR REPLACE INTO catalog_courses (package_id, course_id, title, code, version, version_label, file_name, size, header_sha256, publisher_fp, issuer_fp,"
                            + " issuer_name, price, currency, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        x.packageId, x.courseId, x.title, x.code, x.version, x.versionLabel, x.fileName, x.size, x.headerSha256, x.publisherFingerprint, c.issuerFingerprint,
                        c.issuerName, x.price, x.currency, LicenseToken.isoNow());
            });
        } catch (UserException e) {
            throw e;
        } catch (Exception e) {
            throw new UserException("The course list could not be saved.");
        }
        lockAll();
        store.audit("import", "catalog", c.issuerFingerprint, c.issuerName + " (" + c.courses.size() + " courses)");
        store.activity("import", "Imported course list", c.issuerName + ": " + c.courses.size() + " course(s)");
        return c;
    }

    /** The courses of the imported course lists. */
    public List<CatalogCourse> catalog() {
        List<CatalogCourse> out = new ArrayList<>();
        for (ContentValues r : store.db.rows("SELECT package_id, course_id, title, code, version_label, file_name, size, header_sha256, price, currency, issuer_name FROM catalog_courses ORDER BY title COLLATE NOCASE, version")) {
            CatalogCourse c = new CatalogCourse();
            c.packageId = r.getAsString("package_id");
            c.courseId = r.getAsString("course_id");
            c.title = r.getAsString("title");
            c.code = r.getAsString("code");
            c.versionLabel = r.getAsString("version_label");
            c.fileName = r.getAsString("file_name");
            c.size = r.getAsLong("size");
            c.headerSha256 = r.getAsString("header_sha256");
            c.price = r.getAsString("price") == null ? null : Double.valueOf(r.getAsString("price"));
            c.currency = r.getAsString("currency");
            c.issuerName = r.getAsString("issuer_name");
            Pkg p = find(c.courseId);
            c.installed = p == null ? null : p.id.equals(c.packageId) ? "this" : "other";
            out.add(c);
        }
        return out;
    }

    private static String headerOf(PackageSource s) {
        try (InputStream in = s.open()) {
            return CourseCatalog.headerSha256(in);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Installs the chosen courses of the course lists from the given .pau files
     * (found by file name, otherwise by their signed header). Runs on a worker thread.
     */
    public List<InstallOutcome> installFromCatalog(List<String> packageIds, List<PackageSource> files) {
        List<InstallOutcome> out = new ArrayList<>();
        Map<PackageSource, String> headers = new LinkedHashMap<>();
        for (String id : packageIds) {
            InstallOutcome o = new InstallOutcome();
            o.packageId = id;
            out.add(o);
            CatalogCourse c = null;
            for (CatalogCourse x : catalog()) if (x.packageId.equals(id)) c = x;
            if (c == null) {
                o.message = "Not in a course list.";
                continue;
            }
            o.title = c.title;
            if ("this".equals(c.installed)) {
                o.ok = true;
                o.message = "Already installed";
                continue;
            }
            PackageSource match = null;
            for (int pass = 0; pass < 2 && match == null; pass++)
                for (PackageSource f : files) {
                    // First the file the list names, then any other .pau (renamed copies).
                    if ((pass == 0) != f.name().equals(c.fileName)) continue;
                    String h = headers.get(f);
                    if (h == null && !headers.containsKey(f)) {
                        h = headerOf(f);
                        headers.put(f, h);
                    }
                    if (c.headerSha256.equals(h)) {
                        match = f;
                        break;
                    }
                }
            if (match == null) {
                o.message = c.fileName + " was not found. Copy the .pau files of the course list into the walbong folder.";
                continue;
            }
            try (InputStream in = match.open()) {
                ImportResult r = importStream(in, match.size(), null);
                o.ok = r.packageId.equals(c.packageId);
                o.message = o.ok ? "Installed" : "The file does not match the course list.";
            } catch (UserException e) {
                o.message = e.getMessage();
            } catch (Exception e) {
                o.message = "The file could not be read.";
            }
        }
        return out;
    }

    /* ---------------- packages ---------------- */

    public List<Pkg> packages() {
        List<Pkg> out = new ArrayList<>();
        for (ContentValues r : store.db.rows(SELECT + " ORDER BY course_title COLLATE NOCASE")) out.add(new Pkg(r));
        return out;
    }

    public Pkg find(String courseId) {
        ContentValues r = store.db.row(SELECT + " WHERE course_id = ?", courseId);
        return r == null ? null : new Pkg(r);
    }

    public Pkg packageFor(String courseId) throws UserException {
        Pkg p = find(courseId);
        if (p == null) throw new UserException("Course not installed.");
        return p;
    }

    public LicenseToken.PackageInfo packageInfo(String courseId) {
        ContentValues r = store.db.row("SELECT id, course_id, header_json, publisher_fp FROM packages WHERE course_id = ?", courseId);
        if (r == null) return null;
        try {
            JSONObject h = new JSONObject(r.getAsString("header_json"));
            String id = r.getAsString("id");
            return new LicenseToken.PackageInfo(r.getAsString("course_id"), id, h.getJSONObject("encryption").getString("keyId"), r.getAsString("publisher_fp"),
                catalogIssuer(id, Bytes.sha256Hex(Bytes.utf8(r.getAsString("header_json")))));
        } catch (Exception e) {
            return null;
        }
    }

    public interface Progress {
        void onProgress(long done, long total);
    }

    /**
     * Imports a package from a stream (a picked document or a file in Downloads).
     * Runs on a worker thread.
     */
    public ImportResult importStream(InputStream in, long expectedSize, Progress progress) throws UserException {
        synchronized (importLock) {
            return importLocked(in, expectedSize, progress);
        }
    }

    private ImportResult importLocked(InputStream in, long expectedSize, Progress progress) throws UserException {
        File part = new File(store.coursesDir, ".import-" + Db.newId() + ".part");
        try {
            try (FileOutputStream out = new FileOutputStream(part)) {
                byte[] buf = new byte[65536];
                long done = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    done += n;
                    if (done > MAX_PACKAGE) throw new UserException("The file is too large.");
                    out.write(buf, 0, n);
                    if (progress != null) progress.onProgress(done, expectedSize);
                }
                out.getFD().sync();
            } catch (IOException e) {
                throw new UserException("The file could not be read completely. Check the storage and import it again.");
            }
            return installVerified(part);
        } finally {
            if (part.exists()) //noinspection ResultOfMethodCallIgnored
                part.delete();
        }
    }

    private ImportResult installVerified(File part) throws UserException {
        PauPackage pau = PauPackage.open(part);
        try {
            Pkg existing = find(pau.courseId);
            if (existing != null && existing.version > pau.version)
                throw new UserException("A newer version (" + existing.versionLabel + ") of \"" + pau.courseTitle + "\" is already installed.");
            if (existing != null && existing.id.equals(pau.packageId)) {
                ImportResult same = new ImportResult();
                same.courseId = pau.courseId;
                same.title = pau.courseTitle;
                same.packageId = pau.packageId;
                same.replaced = false;
                same.untrustedFingerprint = trustedOnImport(pau) ? null : pau.publisherFingerprint;
                return same;
            }
            File target = new File(store.coursesDir, pau.courseId.replaceAll("[^A-Za-z0-9_-]", "_") + "-" + pau.packageId.substring(0, Math.min(8, pau.packageId.length())) + ".pau");
            pau.close();
            if (target.exists()) //noinspection ResultOfMethodCallIgnored
                target.delete();
            if (!part.renameTo(target)) throw new UserException("The package could not be stored.");
            String versionLabel = PauPackage.versionLabel(pau.version);
            final File oldFile = existing == null ? null : new File(existing.filePath);
            final ImportResult r = new ImportResult();
            r.courseId = pau.courseId;
            r.title = pau.courseTitle;
            r.packageId = pau.packageId;
            r.replaced = existing != null;
            r.untrustedFingerprint = trustedOnImport(pau) ? null : pau.publisherFingerprint;
            try {
                store.db.tx(() -> {
                    store.db.exec("DELETE FROM packages WHERE course_id = ?", pau.courseId);
                    store.db.exec("INSERT INTO packages (id, course_id, course_title, version, version_label, file_path, file_size, header_json, publisher_fp, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        pau.packageId, pau.courseId, pau.courseTitle, pau.version, versionLabel, target.getAbsolutePath(), target.length(), Bytes.utf8(pau.headerBytes), pau.publisherFingerprint, LicenseToken.isoNow());
                });
            } catch (UserException e) {
                throw e;
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                throw new UserException("The package could not be recorded.");
            }
            if (oldFile != null && !oldFile.equals(target)) //noinspection ResultOfMethodCallIgnored
                oldFile.delete();
            unload(pau.courseId);
            store.audit("import", "package", pau.packageId, pau.courseTitle + " v" + versionLabel);
            store.activity("import", "Imported course", pau.courseTitle + " v" + versionLabel);
            return r;
        } finally {
            pau.close();
        }
    }

    private boolean trustedOnImport(PauPackage pau) {
        return isTrusted(pau.publisherFingerprint) || catalogIssuer(pau.packageId, Bytes.sha256Hex(pau.headerBytes)) != null;
    }

    /** Re-verifies an installed package file (signature and all hashes). */
    public void verifyInstalled(String courseId) throws UserException {
        Pkg p = packageFor(courseId);
        try (PauPackage pau = PauPackage.open(new File(p.filePath))) {
            if (!pau.packageId.equals(p.id)) throw new UserException("The installed package file was replaced.");
            if (!packageTrusted(p)) throw new UserException("The publisher of this course is not trusted yet.");
        }
    }

    public void remove(final String courseId) throws UserException {
        final Pkg p = packageFor(courseId);
        final Student s = store.student();
        try {
            // Package and licenses go together; the backend learns that the licenses left this device.
            store.db.tx(() -> {
                for (ContentValues l : store.db.rows("SELECT id FROM licenses WHERE course_id = ?", courseId))
                    store.outbox.record(SyncOutbox.LICENSE, l.getAsString("id"), "deactivate", new JSONObject().put("courseId", courseId).put("deviceId", store.deviceId), s == null ? null : s.id);
                store.db.exec("DELETE FROM packages WHERE course_id = ?", courseId);
                store.db.exec("DELETE FROM licenses WHERE course_id = ?", courseId);
            });
        } catch (UserException e) {
            throw e;
        } catch (Exception e) {
            throw new UserException("The course could not be removed.");
        }
        unload(courseId);
        //noinspection ResultOfMethodCallIgnored
        new File(p.filePath).delete();
        store.audit("remove", "package", p.id, p.title);
    }

    /** The verified open package of an installed course (kept until the course is unloaded). Call with the lock held. */
    private PauPackage opened(Pkg p) throws UserException {
        PauPackage pau = opened.get(p.courseId);
        if (pau != null && pau.packageId.equals(p.id)) return pau;
        if (pau != null) pau.close();
        opened.remove(p.courseId);
        pau = PauPackage.open(new File(p.filePath));
        if (!pau.packageId.equals(p.id)) {
            pau.close();
            throw new UserException("The installed package file was replaced.");
        }
        opened.put(p.courseId, pau);
        return pau;
    }

    /* ---------------- decryption ---------------- */

    /** The decrypted course document of an authorised course (cached in memory). */
    public synchronized JSONObject load(String courseId) throws UserException {
        JSONObject doc = loaded.get(courseId);
        if (doc != null) return doc;
        store.integrity.requireNotLocked();
        Pkg p = packageFor(courseId);
        if (!packageTrusted(p)) throw new UserException("The publisher of this course is not trusted yet. Import the course list (.pcs) or confirm its fingerprint on My Courses.");
        byte[] key = keys.contentKey(courseId);
        try {
            doc = opened(p).decryptCourse(key);
        } finally {
            Bytes.wipe(key);
        }
        loaded.put(courseId, doc);
        if (p.meta == null) storeMeta(p, doc);
        return doc;
    }

    /** Decrypts with an explicit key (license activation proves the key opens the package). */
    JSONObject decryptWith(String courseId, byte[] key) throws UserException {
        Pkg p = packageFor(courseId);
        try (PauPackage pau = PauPackage.open(new File(p.filePath))) {
            return pau.decryptCourse(key);
        }
    }

    /** Course facts kept in the database so lists can be shown without decrypting. */
    private void storeMeta(Pkg p, JSONObject doc) {
        try {
            JSONObject c = doc.getJSONObject("course");
            JSONArray chapters = doc.optJSONArray("chapters");
            int sections = 0;
            JSONArray chapterSections = new JSONArray();
            for (int i = 0; chapters != null && i < chapters.length(); i++) {
                int n = chapters.getJSONObject(i).optJSONArray("sections") == null ? 0 : chapters.getJSONObject(i).getJSONArray("sections").length();
                sections += n;
                JSONArray ids = new JSONArray();
                for (int k = 0; k < n; k++) ids.put(chapters.getJSONObject(i).getJSONArray("sections").getJSONObject(k).getString("id"));
                chapterSections.put(ids);
            }
            JSONObject meta = new JSONObject().put("code", c.optString("code")).put("description", c.optString("description")).put("author", c.optString("author"))
                .put("versionLabel", c.optString("versionLabel", p.versionLabel)).put("chapters", chapters == null ? 0 : chapters.length()).put("sections", sections)
                .put("assessments", doc.optJSONArray("assessments") == null ? 0 : doc.getJSONArray("assessments").length()).put("chapterSections", chapterSections);
            store.db.exec("UPDATE packages SET meta_json = ? WHERE id = ?", meta.toString(), p.id);
        } catch (Exception ignored) {
            // metadata is optional
        }
    }

    /** Asset bytes of a loaded course (decrypted on demand, bounded memory cache). */
    public synchronized byte[] asset(String courseId, String assetId) throws UserException {
        String key = courseId + "/" + assetId;
        byte[] b = assetCache.get(key);
        if (b != null) return b;
        load(courseId);
        Pkg p = packageFor(courseId);
        byte[] cek = keys.contentKey(courseId);
        try {
            PauPackage pau = opened(p);
            if (!pau.hasAsset(assetId)) throw new UserException("This file is not part of the course package.");
            b = pau.decryptAsset(assetId, cek);
        } finally {
            Bytes.wipe(cek);
        }
        assetCache.put(key, b);
        assetBytes += b.length;
        java.util.Iterator<Map.Entry<String, byte[]>> it = assetCache.entrySet().iterator();
        while (assetBytes > ASSET_CACHE_MAX && it.hasNext()) {
            Map.Entry<String, byte[]> e = it.next();
            if (e.getKey().equals(key)) continue;
            assetBytes -= e.getValue().length;
            it.remove();
        }
        return b;
    }

    /** Asset metadata (fileName, mimeType, kind, size) from the loaded course document. */
    public JSONObject assetInfo(String courseId, String assetId) {
        JSONObject doc;
        synchronized (this) {
            doc = loaded.get(courseId);
        }
        JSONArray a = doc == null ? null : doc.optJSONArray("assets");
        for (int i = 0; a != null && i < a.length(); i++) if (assetId.equals(a.optJSONObject(i).optString("id"))) return a.optJSONObject(i);
        return null;
    }

    public synchronized boolean isLoaded(String courseId) {
        return loaded.containsKey(courseId);
    }

    public synchronized void unload(String courseId) {
        loaded.remove(courseId);
        PauPackage pau = opened.remove(courseId);
        if (pau != null) pau.close();
        java.util.Iterator<Map.Entry<String, byte[]>> it = assetCache.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, byte[]> e = it.next();
            if (e.getKey().startsWith(courseId + "/")) {
                assetBytes -= e.getValue().length;
                it.remove();
            }
        }
    }

    /** Forgets every decrypted course (sign-out, license changes). */
    public synchronized void lockAll() {
        loaded.clear();
        for (PauPackage pau : opened.values()) pau.close();
        opened.clear();
        assetCache.clear();
        assetBytes = 0;
    }

    public synchronized long cacheBytes() {
        return assetBytes;
    }
}
