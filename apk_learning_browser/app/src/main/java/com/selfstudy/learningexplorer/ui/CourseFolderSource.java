package com.selfstudy.learningexplorer.ui;

import android.Manifest;
import android.annotation.TargetApi;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.UriPermission;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;

import androidx.core.content.ContextCompat;

import com.selfstudy.learningexplorer.core.CourseFolder;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Store;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * Reads and writes the "walbong" folder ({@link CourseFolder}) on every Android
 * version: .pau course files and .slspstatus license status files are read
 * from it, .slspsync synchronisation files are written into it.
 *
 * How the folder is reached:
 *  - Android 4.1 - 5.1 (API 16-22): direct file access; READ_ and
 *    WRITE_EXTERNAL_STORAGE from the manifest are granted at install.
 *  - Android 6 - 10 (API 23-29): direct file access after the runtime storage
 *    permission (READ to list, WRITE to export; both are one permission group,
 *    so one prompt). WRITE_EXTERNAL_STORAGE is declared with
 *    maxSdkVersion 29 because newer versions use the folder grant. Android 10
 *    does not apply scoped
 *    storage to this app because it targets API 28, so the
 *    requestLegacyExternalStorage attribute is not needed (it also cannot be
 *    compiled: it exists only from compileSdk 29, and this toolchain,
 *    AGP 3.4.0 / Gradle 5.4.1, builds against API 28).
 *  - Android 11 and newer (API 30+): scoped storage hides other apps' files
 *    from file paths and MANAGE_EXTERNAL_STORAGE needs compileSdk 30. The
 *    student instead picks the folder once in the system folder picker
 *    (ACTION_OPEN_DOCUMENT_TREE, opened at walbong); the read and write grant
 *    is kept (takePersistableUriPermission) and the folder is listed and
 *    written through DocumentsContract. A grant kept by an older version of
 *    the app is read-only: exporting then asks for the folder again.
 */
public final class CourseFolderSource {
    /** First version that uses the folder grant (Build.VERSION_CODES.R; not in the API 28 SDK). */
    public static final int TREE_FROM_SDK = 30;
    private static final String SETTING_TREE = "courseFolderTree";

    public enum State { READY, NEED_PERMISSION, NEED_FOLDER_GRANT, FOLDER_MISSING }

    /** MIME type of written files; keeps the file name exactly as given (no extension added). */
    public static final String BINARY = "application/octet-stream";

    /** Listing outcome: the state and, when READY, the course files (possibly none). */
    public static final class Listing {
        public State state;
        public List<CourseFolder.Entry> entries = new ArrayList<>();
        /** Where the files are looked for, for the explanation text. */
        public String where;
    }

    private CourseFolderSource() {}

    public static boolean usesFolderGrant() {
        return Build.VERSION.SDK_INT >= TREE_FROM_SDK;
    }

    public static File folder() {
        return new File(Environment.getExternalStorageDirectory(), CourseFolder.NAME);
    }

    public static boolean hasReadPermission(Context c) {
        return Build.VERSION.SDK_INT < 23 || ContextCompat.checkSelfPermission(c, Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    public static boolean hasWritePermission(Context c) {
        return Build.VERSION.SDK_INT < 23 || ContextCompat.checkSelfPermission(c, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    /** The runtime permissions to request before reading or writing the folder by path (API 23-29). */
    public static String[] storagePermissions() {
        return new String[] {Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE};
    }

    /** Lists the course files (worker thread). */
    public static Listing list(Context c) {
        return list(c, CourseFolder::isPackageName);
    }

    /** Lists the files whose names {@code filter} accepts (worker thread). */
    public static Listing list(Context c, CourseFolder.NameFilter filter) {
        Listing l = new Listing();
        if (!usesFolderGrant()) {
            File dir = folder();
            l.where = dir.getAbsolutePath();
            if (!hasReadPermission(c)) {
                l.state = State.NEED_PERMISSION;
                return l;
            }
            List<CourseFolder.Entry> e = CourseFolder.scan(dir, filter);
            l.state = e == null ? State.FOLDER_MISSING : State.READY;
            if (e != null) l.entries = e;
            return l;
        }
        return listTree(c, l, filter);
    }

    @TargetApi(21)
    private static Listing listTree(Context c, Listing l, CourseFolder.NameFilter filter) {
        l.where = T.t("Internal storage") + "/" + CourseFolder.NAME;
        Uri tree = grantedTree(c, false);
        if (tree == null) {
            l.state = State.NEED_FOLDER_GRANT;
            return l;
        }
        ContentResolver cr = c.getContentResolver();
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        String[] cols = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED, DocumentsContract.Document.COLUMN_MIME_TYPE};
        try (Cursor cur = cr.query(children, cols, null, null, null)) {
            if (cur == null) {
                l.state = State.FOLDER_MISSING;
                return l;
            }
            while (cur.moveToNext()) {
                String name = cur.getString(1);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(cur.getString(4)) || !filter.accept(name)) continue;
                Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, cur.getString(0));
                l.entries.add(new CourseFolder.Entry(name, cur.isNull(2) ? -1 : cur.getLong(2), cur.isNull(3) ? 0 : cur.getLong(3), doc.toString()));
            }
        } catch (SecurityException | IllegalArgumentException e) {
            // The folder was deleted or the grant revoked: ask again.
            forgetTree(c);
            l.state = State.NEED_FOLDER_GRANT;
            return l;
        }
        CourseFolder.sort(l.entries);
        l.state = State.READY;
        return l;
    }

    /** The stored folder grant, if Android still holds it (with write access when {@code write}). */
    @TargetApi(21)
    private static Uri grantedTree(Context c, boolean write) {
        String stored = Store.get(c).db.setting(SETTING_TREE);
        if (stored == null) return null;
        for (UriPermission p : c.getContentResolver().getPersistedUriPermissions())
            if (p.isReadPermission() && (!write || p.isWritePermission()) && p.getUri().toString().equals(stored)) return p.getUri();
        return null;
    }

    private static void forgetTree(Context c) {
        Store.get(c).db.exec("DELETE FROM settings WHERE key = ?", SETTING_TREE);
    }

    /** The system folder picker, opened at Internal storage/walbong where the platform supports it. */
    @TargetApi(21)
    public static Intent folderPicker() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        if (Build.VERSION.SDK_INT >= 26)
            i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, Uri.parse("content://com.android.externalstorage.documents/document/primary%3A" + CourseFolder.NAME));
        return i;
    }

    /**
     * Keeps the read and write grant of the folder the student picked, so it is
     * asked only once. When the picker granted only read access, the read grant
     * is kept (course files can still be listed) and exporting asks again.
     */
    @TargetApi(21)
    public static void keepTree(Context c, Uri tree, int resultFlags) throws UserException {
        ContentResolver cr = c.getContentResolver();
        int rw = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        try {
            if ((resultFlags & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0) cr.takePersistableUriPermission(tree, rw);
            else cr.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException e) {
            try {
                cr.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (SecurityException e2) {
                throw new UserException("Access to the folder was not granted. Choose the folder again.");
            }
        }
        Store.get(c).db.setSetting(SETTING_TREE, tree.toString());
    }

    /* ---------------- writing ---------------- */

    /** Whether a file can be written into the folder now, or what has to be asked first. */
    public static State writeState(Context c) {
        if (!usesFolderGrant()) return hasWritePermission(c) ? State.READY : State.NEED_PERMISSION;
        return writableTree(c) != null ? State.READY : State.NEED_FOLDER_GRANT;
    }

    @TargetApi(21)
    private static Uri writableTree(Context c) {
        return grantedTree(c, true);
    }

    public interface Content {
        void write(OutputStream out) throws Exception;
    }

    /**
     * Writes a new file named {@code name} into the folder (worker thread) and
     * returns where it is, for the student. The content is complete when this
     * returns; on failure the partial file is removed and the error rethrown.
     * By path the file is written as "name.part" and renamed when complete;
     * through the folder grant it is created and written, and deleted on failure.
     */
    public static String writeFile(Context c, String name, Content content) throws Exception {
        if (!usesFolderGrant()) {
            File dir = folder();
            if (!dir.isDirectory() && !dir.mkdirs()) throw new UserException("The walbong folder could not be created. Check the storage permission and free space.");
            File part = new File(dir, name + ".part");
            File target = new File(dir, name);
            try {
                FileOutputStream out = new FileOutputStream(part);
                try {
                    content.write(out);
                    out.flush();
                    out.getFD().sync();
                } finally {
                    out.close();
                }
                if ((target.exists() && !target.delete()) || !part.renameTo(target)) throw new UserException("The file could not be saved.");
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                if (e instanceof FileNotFoundException || e instanceof SecurityException) throw new UserException("The file could not be saved.");
                throw e;
            }
            return target.getAbsolutePath();
        }
        return writeTree(c, name, content);
    }

    @TargetApi(21)
    private static String writeTree(Context c, String name, Content content) throws Exception {
        Uri tree = writableTree(c);
        if (tree == null) throw new UserException("Choose the walbong folder again to allow saving files in it.");
        ContentResolver cr = c.getContentResolver();
        Uri doc;
        try {
            doc = DocumentsContract.createDocument(cr, DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)), BINARY, name);
        } catch (SecurityException | IllegalArgumentException | FileNotFoundException e) {
            doc = null;
        }
        if (doc == null) throw new UserException("The file could not be saved.");
        try {
            writeUri(c, doc, content);
        } catch (Exception e) {
            try {
                DocumentsContract.deleteDocument(cr, doc);
            } catch (Exception ignored) {
                // nothing more to clean up
            }
            throw e;
        }
        return T.t("Internal storage") + "/" + CourseFolder.NAME + "/" + displayName(c, doc, name);
    }

    /** Writes a document the student created (ACTION_CREATE_DOCUMENT) or the app created; complete when this returns. */
    public static void writeUri(Context c, Uri uri, Content content) throws Exception {
        OutputStream out;
        try {
            out = c.getContentResolver().openOutputStream(uri, "w");
        } catch (FileNotFoundException | SecurityException e) {
            out = null;
        }
        if (out == null) throw new UserException("The file could not be saved.");
        try {
            content.write(out);
            out.flush();
        } finally {
            out.close();
        }
    }

    private static String displayName(Context c, Uri doc, String fallback) {
        try (Cursor cur = c.getContentResolver().query(doc, new String[] {android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cur != null && cur.moveToFirst() && !cur.isNull(0)) return cur.getString(0);
        } catch (Exception ignored) {
            // the name given is shown
        }
        return fallback;
    }

    /** Opens a listed course file. */
    public static InputStream open(Context c, CourseFolder.Entry e) throws UserException {
        try {
            if (e.location.startsWith("content:")) {
                InputStream in = c.getContentResolver().openInputStream(Uri.parse(e.location));
                if (in == null) throw new UserException("The file could not be opened.");
                return in;
            }
            return new FileInputStream(new File(e.location));
        } catch (FileNotFoundException | SecurityException ex) {
            throw new UserException("The file could not be opened.");
        }
    }
}
