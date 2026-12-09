package com.selfstudy.learningexplorer.ui.pages;

import android.Manifest;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.StatFs;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.CourseFolder;
import com.selfstudy.learningexplorer.core.PauPackage;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Library;
import com.selfstudy.learningexplorer.ui.CourseFolderSource;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * Downloads (mockup "downloads"): course package files (.pau) found on this
 * device — the walbong folder, the Download folder and the app's own folder —
 * with their state (new, update, installed, invalid), install and update,
 * local storage use and the facts of the selected package.
 */
public final class DownloadsPage extends Page {
    private static final int REQ_STORAGE = 61;

    private static final class Item {
        String name;
        long size;
        long modified;
        /** File path or content:// document of the walbong folder. */
        String location;
        String title;
        String courseId;
        String version;
        String packageId;
        /** new | installed | update | older | invalid | unknown */
        String state;
        String error;
    }

    private static final class Scan {
        List<Item> items = new ArrayList<>();
        CourseFolderSource.State walbong;
        long used;
        long total;
    }

    private String tab = "all";
    private boolean newestFirst = true;
    private String query = "";
    private boolean searching;
    private String selected;
    private Scan scan;

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved != null) tab = saved.getString("tab", "all");
    }

    @Override
    public void onSaveInstanceState(@NonNull Bundle out) {
        super.onSaveInstanceState(out);
        out.putString("tab", tab);
    }

    @Override
    protected String[] menuItems() {
        return new String[] {"Import (.pau)", "My Courses"};
    }

    @Override
    protected boolean onMenuItem(String item) {
        if ("Import (.pau)".equals(item)) openImport();
        else if ("My Courses".equals(item)) main().show("courses", null);
        else return false;
        return true;
    }

    private void openImport() {
        Bundle a = new Bundle();
        a.putBoolean(CoursesPage.ARG_OPEN_IMPORT, true);
        main().show("courses", a);
    }

    private List<File> pathFolders() {
        List<File> out = new ArrayList<>();
        // By path only up to Android 10; newer versions reach walbong through the folder grant.
        if (!CourseFolderSource.usesFolderGrant()) out.add(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS));
        File own = ctx().getExternalFilesDir("Courses");
        if (own != null) out.add(own);
        return out;
    }

    private boolean canRead() {
        return Build.VERSION.SDK_INT < 23 || ContextCompat.checkSelfPermission(ctx(), Manifest.permission.READ_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("Downloads", R.drawable.ic_download, action(R.drawable.ic_folder, "Import (.pau)", v -> openImport()),
            action(R.drawable.ic_search, "Search", v -> {
                searching = !searching;
                if (!searching) query = "";
                rebuildFromTop();
            })));
        final LinearLayout b = scrollBody(root);
        banner(b, bannerIcon(R.drawable.ic_package), T.t("Course Package Downloads"), T.t("Find, install and update encrypted course packages (.pau)"), R.drawable.ic_lock);
        if (searching) {
            final android.widget.EditText q = new android.widget.EditText(ctx());
            q.setHint(T.t("Search packages"));
            q.setSingleLine(true);
            q.setText(query);
            q.setBackgroundResource(R.drawable.bg_input);
            q.setPadding(dp(14), dp(10), dp(14), dp(10));
            b.addView(q, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 12));
            q.setOnEditorActionListener((v, a, e) -> {
                query = q.getText().toString().trim();
                rebuild();
                return true;
            });
        }
        final LinearLayout content = new LinearLayout(ctx());
        content.setOrientation(LinearLayout.VERTICAL);
        b.addView(content);
        if (!canRead() && !CourseFolderSource.usesFolderGrant()) {
            hint(content, T.t("Learning Explorer needs permission to read files on this device to list the files in the walbong folder."));
            button(content, "Allow access", R.drawable.ic_folder_open, true, v -> requestPermissions(CourseFolderSource.storagePermissions(), REQ_STORAGE));
            return;
        }
        final Context app = ctx().getApplicationContext();
        final List<File> folders = pathFolders();
        asyncLoading(content, () -> scan(app, folders), s -> {
            scan = s;
            render(content, s);
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQ_STORAGE) rebuild();
    }

    private Scan scan(Context app, List<File> folders) {
        Scan s = new Scan();
        CourseFolderSource.Listing l = CourseFolderSource.list(app);
        s.walbong = l.state;
        for (CourseFolder.Entry e : l.entries) s.items.add(inspect(app, e.name, e.size, e.modified, e.location));
        for (File dir : folders) {
            List<CourseFolder.Entry> found = CourseFolder.scan(dir);
            if (found == null) continue;
            for (CourseFolder.Entry e : found) {
                boolean dup = false;
                for (Item i : s.items) if (i.location.equals(e.location)) dup = true;
                if (!dup) s.items.add(inspect(app, e.name, e.size, e.modified, e.location));
            }
        }
        try {
            StatFs fs = new StatFs(app.getFilesDir().getAbsolutePath());
            long block;
            long blocks;
            long avail;
            if (Build.VERSION.SDK_INT >= 18) {
                block = fs.getBlockSizeLong();
                blocks = fs.getBlockCountLong();
                avail = fs.getAvailableBlocksLong();
            } else {
                block = legacy(fs, 0);
                blocks = legacy(fs, 1);
                avail = legacy(fs, 2);
            }
            s.total = block * blocks;
            s.used = s.total - block * avail;
        } catch (RuntimeException ignored) {
            // storage facts unavailable
        }
        return s;
    }

    /** Reads the package header (course, version) and compares it with the installed course. */
    private Item inspect(Context app, String name, long size, long modified, String location) {
        Item it = new Item();
        it.name = name;
        it.size = size;
        it.modified = modified;
        it.location = location;
        it.title = name;
        File temp = null;
        try {
            File f;
            if (location.startsWith("content:")) {
                // ZipFile needs a real file: a copy in the app cache, only for packages of a reasonable size.
                if (size > 64L * 1024 * 1024) throw new IllegalStateException("large");
                temp = File.createTempFile("inspect", ".pau", app.getCacheDir());
                try (InputStream in = app.getContentResolver().openInputStream(Uri.parse(location));
                     java.io.OutputStream out = new java.io.FileOutputStream(temp)) {
                    if (in == null) throw new UserException("The file could not be opened.");
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                f = temp;
            } else f = new File(location);
            try (PauPackage p = PauPackage.open(f)) {
                it.title = p.courseTitle;
                it.courseId = p.courseId;
                it.packageId = p.packageId;
                it.version = PauPackage.versionLabel(p.version);
                Library.Pkg installed = store.library.find(p.courseId);
                if (installed == null) it.state = "new";
                else if (installed.id.equals(p.packageId)) it.state = "installed";
                else if (p.version > installed.version) it.state = "update";
                else if (p.version < installed.version) it.state = "older";
                else it.state = "update";
            }
        } catch (UserException e) {
            it.state = "invalid";
            it.error = e.getMessage();
        } catch (Exception e) {
            // The header could not be read here; the package is still verified fully when it is installed.
            it.state = "unknown";
        } finally {
            //noinspection ResultOfMethodCallIgnored
            if (temp != null) temp.delete();
        }
        return it;
    }

    @SuppressWarnings("deprecation")
    private static long legacy(StatFs fs, int what) {
        return what == 0 ? fs.getBlockSize() : what == 1 ? fs.getBlockCount() : fs.getAvailableBlocks();
    }

    private boolean inTab(Item i) {
        if (!query.isEmpty() && !(i.name + " " + i.title).toLowerCase(Locale.ROOT).contains(query.toLowerCase(Locale.ROOT))) return false;
        switch (tab) {
            case "available":
                return "new".equals(i.state) || "update".equals(i.state) || "unknown".equals(i.state);
            case "installed":
                return "installed".equals(i.state) || "older".equals(i.state);
            case "invalid":
                return "invalid".equals(i.state);
            default:
                return true;
        }
    }

    private void render(final LinearLayout b, final Scan s) {
        b.removeAllViews();
        int[] n = new int[4];
        String[] ids = {"all", "available", "installed", "invalid"};
        String keep = tab;
        for (int k = 0; k < ids.length; k++) {
            tab = ids[k];
            for (Item i : s.items) if (inTab(i)) n[k]++;
        }
        tab = keep;
        String[][] items = {{"all", T.t("All Packages") + " (" + n[0] + ")"}, {"available", T.t("Available") + " (" + n[1] + ")"},
            {"installed", T.t("Installed") + " (" + n[2] + ")"}, {"invalid", T.t("Failed") + " (" + n[3] + ")"}};
        b.addView(tabs(items, new int[] {R.drawable.ic_download, R.drawable.ic_refresh_cw, R.drawable.ic_check_circle_2, R.drawable.ic_alert_triangle}, tab, id -> {
            tab = id;
            render(b, s);
        }));

        // Local storage and import.
        LinearLayout top = new LinearLayout(ctx());
        top.setOrientation(LinearLayout.HORIZONTAL);
        b.addView(top, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        LinearLayout st = new LinearLayout(ctx());
        st.setOrientation(LinearLayout.HORIZONTAL);
        st.setGravity(Gravity.CENTER_VERTICAL);
        st.setBackgroundResource(R.drawable.bg_card);
        st.setPadding(dp(12), dp(12), dp(12), dp(12));
        FrameLayout ic = new FrameLayout(ctx());
        ic.setBackground(Ui.rounded(col(R.color.tintBlue), dp(12)));
        ImageView iv = new ImageView(ctx());
        iv.setImageResource(R.drawable.ic_hard_drive);
        Ui.tint(iv, col(R.color.primary));
        ic.addView(iv, new FrameLayout.LayoutParams(dp(28), dp(28), Gravity.CENTER));
        st.addView(ic, new LinearLayout.LayoutParams(dp(48), dp(48)));
        LinearLayout stt = new LinearLayout(ctx());
        stt.setOrientation(LinearLayout.VERTICAL);
        stt.setPadding(dp(12), 0, 0, 0);
        stt.addView(Ui.text(ctx(), T.t("Local Storage"), 16, col(R.color.textPrimary), true));
        int pct = s.total > 0 ? (int) Math.round(100.0 * s.used / s.total) : 0;
        stt.addView(Ui.text(ctx(), T.t("Used") + ": " + Ui.size(s.used) + " / " + Ui.size(s.total), 13, col(R.color.textSecondary), false));
        LinearLayout bar = new LinearLayout(ctx());
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.addView(progress(null, pct), new LinearLayout.LayoutParams(0, dp(8), 1));
        bar.addView(Ui.text(ctx(), "  " + pct + "%", 13, col(R.color.textPrimary), true));
        stt.addView(bar, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 0));
        st.addView(stt, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        View imp = button(null, "Import .pau", R.drawable.ic_folder_input, true, v -> openImport());
        if (narrow()) {
            top.setOrientation(LinearLayout.VERTICAL);
            top.addView(st, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            top.addView(imp, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, dp(52), 0, 10, 0, 0));
        } else {
            top.addView(st, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1.6f));
            LinearLayout impBox = new LinearLayout(ctx());
            impBox.setGravity(Gravity.CENTER);
            impBox.setBackgroundResource(R.drawable.bg_card);
            impBox.setPadding(dp(8), dp(8), dp(8), dp(8));
            impBox.addView(imp, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1);
            lp.leftMargin = dp(10);
            top.addView(impBox, lp);
        }

        if (s.walbong == CourseFolderSource.State.NEED_FOLDER_GRANT || s.walbong == CourseFolderSource.State.NEED_PERMISSION)
            hint(b, T.t("The walbong folder is not listed yet: tap \"Import .pau\" and allow access to it."));

        // Download list with sort order.
        List<Item> shown = new ArrayList<>();
        for (Item i : s.items) if (inTab(i)) shown.add(i);
        if (newestFirst) Collections.sort(shown, (x, y) -> x.modified != y.modified ? (x.modified < y.modified ? 1 : -1) : x.name.compareToIgnoreCase(y.name));
        else Collections.sort(shown, (x, y) -> x.name.compareToIgnoreCase(y.name));
        LinearLayout list = card(b, null, 0);
        list.setPadding(dp(12), dp(12), dp(4), dp(6));
        cardTitle(list, T.t("Package List") + " (" + shown.size() + ")", R.drawable.ic_list, newestFirst ? "Newest First" : "By Name", v -> {
            newestFirst = !newestFirst;
            render(b, s);
        });
        if (shown.isEmpty()) empty(list, R.drawable.ic_package, "No course packages found", "Copy .pau files into the \"walbong\" folder in internal storage, then tap Refresh.");
        Item sel = null;
        for (int k = 0; k < shown.size(); k++) {
            final Item it = shown.get(k);
            if (it.location.equals(selected)) sel = it;
            if (k > 0) divider(list);
            itemRow(list, it, b, s);
        }
        if (sel == null && !shown.isEmpty()) sel = shown.get(0);
        if (sel != null) packageInfo(b, sel);
    }

    private void itemRow(LinearLayout list, final Item it, final LinearLayout b, final Scan s) {
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, dp(10), 0, dp(10));
        if (it.location.equals(selected)) r.setBackground(Ui.rounded(col(R.color.tintBlue), dp(10)));
        r.addView(Ui.courseBadge(ctx(), it.title, 48));
        LinearLayout t = new LinearLayout(ctx());
        t.setOrientation(LinearLayout.VERTICAL);
        t.setPadding(dp(12), 0, dp(6), 0);
        TextView name = Ui.text(ctx(), it.name, 15, col(R.color.textPrimary), true);
        name.setMaxLines(2);
        name.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        t.addView(name);
        t.addView(Ui.text(ctx(), (it.size >= 0 ? Ui.size(it.size) : "") + (it.version != null ? "  ·  v" + it.version : ""), 13, col(R.color.textSecondary), false));
        LinearLayout chips = new LinearLayout(ctx());
        chips.setPadding(0, dp(5), 0, 0);
        chips.addView(stateChip(it));
        t.addView(chips);
        r.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        boolean installable = "new".equals(it.state) || "update".equals(it.state) || "unknown".equals(it.state);
        int icon = installable ? R.drawable.ic_download : "installed".equals(it.state) ? R.drawable.ic_folder_open : R.drawable.ic_info;
        String desc = installable ? ("update".equals(it.state) ? "Update" : "Install") : "installed".equals(it.state) ? "My Courses" : "Details";
        ImageView act = iconButton(icon, col(R.color.primary), T.t(desc), v -> {
            if ("new".equals(it.state) || "update".equals(it.state) || "unknown".equals(it.state)) install(it);
            else if ("installed".equals(it.state)) main().show("courses", null);
            else Ui.info(ctx(), it.name, it.error != null ? T.t(it.error) : T.t("Older version"));
        });
        act.setBackground(Ui.rounded(col(R.color.tintBlue), dp(12)));
        act.setLayoutParams(Ui.lpMargins(ctx(), dp(46), dp(46), 0, 0, 2, 0));
        r.addView(act);
        final ImageView more = iconButton(R.drawable.ic_more_vertical, col(R.color.textPrimary), T.t("More options"), null);
        more.setLayoutParams(new LinearLayout.LayoutParams(dp(36), dp(46)));
        more.setPadding(dp(6), dp(12), dp(6), dp(12));
        more.setOnClickListener(v -> {
            androidx.appcompat.widget.PopupMenu pm = new androidx.appcompat.widget.PopupMenu(ctx(), more);
            pm.getMenu().add(0, 0, 0, T.t("Details"));
            if (installable) pm.getMenu().add(0, 1, 1, T.t("update".equals(it.state) ? "Update" : "Install"));
            pm.setOnMenuItemClickListener(mi -> {
                if (mi.getItemId() == 1) install(it);
                else {
                    selected = it.location;
                    render(b, s);
                }
                return true;
            });
            pm.show();
        });
        r.addView(more);
        r.setOnClickListener(v -> {
            selected = it.location;
            render(b, s);
        });
        list.addView(r);
    }

    private TextView stateChip(Item it) {
        switch (it.state) {
            case "installed":
                return chip(T.t("Installed"), R.drawable.ic_check_circle_2, R.color.green, R.color.tintGreen);
            case "new":
                return chip(T.t("New"), R.drawable.ic_download, R.color.blue, R.color.tintBlue);
            case "update":
                return chip(T.t("Update available"), R.drawable.ic_refresh_cw, R.color.amber, R.color.tintAmber);
            case "older":
                return chip(T.t("Older version"), R.drawable.ic_clock, R.color.textSecondary, R.color.surfaceAlt);
            case "unknown":
                return chip(T.t("Not checked"), R.drawable.ic_help_circle, R.color.textSecondary, R.color.surfaceAlt);
            default:
                return chip(T.t("Invalid"), R.drawable.ic_alert_triangle, R.color.red, R.color.tintRed);
        }
    }

    private void packageInfo(LinearLayout b, Item it) {
        LinearLayout c = card(b, null, 0);
        c.setBackground(Ui.rounded(col(R.color.surfaceAlt), dp(18)));
        cardTitle(c, "Package Information", R.drawable.ic_info, null, null);
        kv(c, "Selected", it.name);
        kv(c, "Course", it.title);
        kv(c, "Version", it.version == null ? "-" : "v" + it.version);
        kv(c, "Course ID", it.courseId == null ? "-" : it.courseId);
        kv(c, "Size", it.size >= 0 ? Ui.size(it.size) : "-");
        kv(c, "Encrypted", "invalid".equals(it.state) ? "-" : T.t("Yes") + " (AES-256-GCM)");
        kv(c, "Created", it.modified > 0 ? java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM).format(new java.util.Date(it.modified)) : "-");
        kv(c, "Location", it.location.startsWith("content:") ? T.t("Internal storage") + "/" + CourseFolder.NAME + "/" + it.name : it.location);
        if (it.error != null) c.addView(Ui.text(ctx(), T.t(it.error), 13, col(R.color.red), false));
    }

    private void hint(LinearLayout box, String text) {
        TextView t = Ui.text(ctx(), text, 14, col(R.color.textSecondary), false);
        t.setPadding(dp(4), dp(4), dp(4), dp(10));
        box.addView(t);
    }

    private void install(final Item it) {
        final Context app = ctx().getApplicationContext();
        // A modal progress dialog: verifying a large package takes a while and a second tap must not start another import.
        runWithProgress("Import (.pau)", "Copying and verifying the package...", progress -> {
            try (InputStream in = it.location.startsWith("content:") ? CourseFolderSource.open(app, new CourseFolder.Entry(it.name, it.size, it.modified, it.location))
                : new FileInputStream(new File(it.location))) {
                return store.library.importStream(in, it.size, progress);
            }
        }, r -> {
            Ui.toast(ctx(), T.t(r.replaced ? "Course updated" : "Imported course") + ": " + r.title);
            if (r.untrustedFingerprint != null || r.replaced) {
                // Trust and license steps are on My Courses (an update needs a license for the new version).
                main().show("courses", null);
            } else rebuild();
        });
    }
}
