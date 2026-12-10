package com.selfstudy.learningexplorer.ui.pages;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;

import com.google.android.material.chip.Chip;
import com.google.android.material.chip.ChipGroup;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.CourseFolder;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Library;
import com.selfstudy.learningexplorer.data.Licenses;
import com.selfstudy.learningexplorer.data.Reports;
import com.selfstudy.learningexplorer.ui.CourseFolderSource;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

import java.io.InputStream;
import java.util.List;

/** Course list (SRS 9 "course list"): import .pau packages, view authorised courses and their status. */
public final class CoursesPage extends Page {
    public static final String ARG_IMPORT_URI = "importUri";
    /** Opens the walbong import dialog right away (Downloads › Import .pau). */
    public static final String ARG_OPEN_IMPORT = "openImport";
    private static final int REQ_IMPORT = 21;
    private static final int REQ_PEM = 22;
    private static final int REQ_FOLDER_TREE = 23;
    private static final int REQ_STORAGE = 24;
    private static final int REQ_COURSE_LIST = 25;
    /** Courses ticked in the course list (package ids). */
    private final java.util.Set<String> picked = new java.util.LinkedHashSet<>();
    private LinearLayout catalogHost;
    private String filter = "all";
    private String query = "";
    private boolean searching;

    @Override
    protected String[] menuItems() {
        return new String[] {"Import course list (.pcs)", "Import (.pau)", "Downloads", "License (QR)"};
    }

    @Override
    protected boolean onMenuItem(String item) {
        if ("Import course list (.pcs)".equals(item)) importCourseList();
        else if ("Import (.pau)".equals(item)) openCourseFolder();
        else if ("Downloads".equals(item)) main().show("downloads", null);
        else if ("License (QR)".equals(item)) main().show("license", null);
        else return false;
        return true;
    }

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Bundle a = getArguments();
        if (a != null && a.getString(ARG_IMPORT_URI) != null && saved == null) {
            final Uri uri = Uri.parse(a.getString(ARG_IMPORT_URI));
            a.remove(ARG_IMPORT_URI);
            Ui.post(() -> {
                if (isAdded()) importUri(uri);
            });
        }
        if (a != null && a.getBoolean(ARG_OPEN_IMPORT) && saved == null) {
            a.remove(ARG_OPEN_IMPORT);
            Ui.post(() -> {
                if (isAdded()) openCourseFolder();
            });
        }
    }

    /** Courses whose license cannot be used (shown on the "Expired" tab). */
    private static boolean unusable(Reports.CourseSummary c) {
        return LicenseToken.EXPIRED.equals(c.license) || LicenseToken.INVALID.equals(c.license) || Licenses.REVOKED.equals(c.license) || Licenses.DEACTIVATED.equals(c.license);
    }

    private boolean matches(Reports.CourseSummary c, String f) {
        if (!query.isEmpty() && !c.title.toLowerCase(java.util.Locale.ROOT).contains(query.toLowerCase(java.util.Locale.ROOT))) return false;
        if ("expired".equals(f)) return unusable(c);
        return "all".equals(f) || f.equals(c.status);
    }

    private List<Reports.CourseSummary> lastList;
    private LinearLayout tabHost;
    private LinearLayout listHost;

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("My Courses", R.drawable.ic_book_open, action(R.drawable.ic_search, "Search", v -> {
            searching = !searching;
            if (!searching) query = "";
            rebuildFromTop();
        })));
        final LinearLayout b = scrollBody(root);
        if (searching) {
            final android.widget.EditText q = new android.widget.EditText(ctx());
            q.setHint(T.t("Search courses"));
            q.setSingleLine(true);
            q.setText(query);
            q.setBackgroundResource(R.drawable.bg_input);
            q.setPadding(dp(14), dp(10), dp(14), dp(10));
            b.addView(q, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 12));
            q.addTextChangedListener(new android.text.TextWatcher() {
                @Override
                public void beforeTextChanged(CharSequence x, int st, int c, int a) {
                }

                @Override
                public void onTextChanged(CharSequence x, int st, int bf, int c) {
                }

                @Override
                public void afterTextChanged(android.text.Editable e) {
                    query = e.toString().trim();
                    refresh();
                }
            });
            q.requestFocus();
        }
        catalogHost = new LinearLayout(ctx());
        catalogHost.setOrientation(LinearLayout.VERTICAL);
        b.addView(catalogHost);
        async(() -> store.library.catalog(), this::renderCatalog);
        tabHost = new LinearLayout(ctx());
        tabHost.setOrientation(LinearLayout.VERTICAL);
        b.addView(tabHost);
        listHost = new LinearLayout(ctx());
        listHost.setOrientation(LinearLayout.VERTICAL);
        b.addView(listHost);
        async(() -> store.reports.courses(), list -> {
            lastList = list;
            refresh();
        });
    }

    /** Redraws the tabs (with counts) and the list for the current filter and search text. */
    private void refresh() {
        if (lastList == null || tabHost == null) return;
        renderTabs(tabHost, lastList);
        renderList(listHost, lastList);
    }

    private void renderTabs(LinearLayout host, List<Reports.CourseSummary> list) {
        host.removeAllViews();
        int[] n = new int[4];
        String[] ids = {"all", "in_progress", "completed", "expired"};
        for (Reports.CourseSummary c : list)
            for (int i = 0; i < ids.length; i++) if (matches(c, ids[i])) n[i]++;
        String[][] items = {{"all", T.t("All") + " (" + n[0] + ")"}, {"in_progress", T.t("In Progress") + " (" + n[1] + ")"},
            {"completed", T.t("Completed") + " (" + n[2] + ")"}, {"expired", T.t("Expired") + " (" + n[3] + ")"}};
        host.addView(tabs(items, new int[] {R.drawable.ic_layers, R.drawable.ic_play_circle, R.drawable.ic_check_circle_2, R.drawable.ic_clock}, filter, id -> {
            filter = id;
            refresh();
        }));
    }

    private void renderList(LinearLayout b, List<Reports.CourseSummary> list) {
        b.removeAllViews();
        int shown = 0;
        for (Reports.CourseSummary c : list) {
            if (!matches(c, filter)) continue;
            shown++;
            courseCard(b, c);
        }
        if (list.isEmpty()) empty(b, R.drawable.ic_book_open, "No courses imported", "Import a .pau package from your teacher, a USB stick or the Downloads page.");
        else if (shown == 0) empty(b, R.drawable.ic_search, "No course matches", null);
        softButton(b, "Import course list (.pcs)", R.drawable.ic_list_checks, v -> importCourseList());
        View imp = softButton(null, "Import .pau Package", R.drawable.ic_upload, v -> openCourseFolder());
        View lic = softButton(null, "License (QR)", R.drawable.ic_qr_code, v -> main().show("license", null));
        if (narrow()) {
            b.addView(imp, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, dp(54), 0, 6, 0, 4));
            b.addView(lic, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, dp(54), 0, 4, 0, 4));
        } else buttonRow(b, imp, lic);
    }

    /** The chip of a course: its license problem, otherwise its learning status. */
    private TextView statusChip(Reports.CourseSummary c) {
        if ("untrusted".equals(c.license)) return chip(T.t("Publisher not trusted"), R.drawable.ic_shield, R.color.amber, R.color.tintAmber);
        if ("none".equals(c.license)) return chip(T.t("Not licensed"), R.drawable.ic_key_round, R.color.amber, R.color.tintAmber);
        if (LicenseToken.EXPIRED.equals(c.license)) return chip(T.t("Expired"), R.drawable.ic_clock, R.color.red, R.color.tintRed);
        if (Licenses.REVOKED.equals(c.license)) return chip(T.t("Revoked"), R.drawable.ic_x_circle, R.color.red, R.color.tintRed);
        if (Licenses.DEACTIVATED.equals(c.license)) return chip(T.t("Deactivated"), R.drawable.ic_x_circle, R.color.red, R.color.tintRed);
        if (!"active".equals(c.license)) return chip(T.t("Invalid"), R.drawable.ic_alert_triangle, R.color.red, R.color.tintRed);
        if ("completed".equals(c.status)) return chip(T.t("Completed"), R.drawable.ic_badge_check, R.color.blue, R.color.tintBlue);
        if ("in_progress".equals(c.status)) return chip(T.t("In Progress"), 0, R.color.green, R.color.tintGreen);
        return chip(T.t("Not Started"), 0, R.color.textSecondary, R.color.surfaceAlt);
    }

    private void courseCard(LinearLayout b, final Reports.CourseSummary c) {
        LinearLayout card = card(b, null, 0);
        card.setPadding(dp(12), dp(12), dp(6), dp(12));
        LinearLayout row = new LinearLayout(ctx());
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.addView(Ui.courseBadge(ctx(), c.title, 76));
        LinearLayout col = new LinearLayout(ctx());
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(12), 0, 0, 0);
        LinearLayout top = new LinearLayout(ctx());
        top.setGravity(Gravity.TOP);
        TextView title = Ui.text(ctx(), c.title, 17, col(R.color.textPrimary), true);
        title.setMaxLines(2);
        title.setEllipsize(TextUtils.TruncateAt.END);
        top.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        final android.widget.ImageView more = iconButton(R.drawable.ic_more_vertical, col(R.color.textPrimary), T.t("More options"), null);
        more.setLayoutParams(new LinearLayout.LayoutParams(dp(34), dp(34)));
        more.setPadding(dp(6), dp(6), dp(6), dp(6));
        more.setOnClickListener(v -> courseMenu(more, c));
        top.addView(more);
        col.addView(top);
        col.addView(Ui.text(ctx(), T.t("Version") + ": " + c.versionLabel + "  |  " + T.t("Size") + ": " + Ui.size(c.fileSize), 13, col(R.color.textSecondary), false));
        LinearLayout chipRow = new LinearLayout(ctx());
        chipRow.setPadding(0, dp(6), 0, 0);
        chipRow.addView(statusChip(c));
        col.addView(chipRow);
        if (Licenses.REVOKED.equals(c.license) || Licenses.DEACTIVATED.equals(c.license)) {
            TextView why = Ui.text(ctx(), T.t(c.licenseReason), 13, col(R.color.red), false);
            why.setPadding(0, dp(4), 0, 0);
            col.addView(why);
        }
        row.addView(col, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        card.addView(row);
        LinearLayout bottom = new LinearLayout(ctx());
        bottom.setGravity(Gravity.CENTER_VERTICAL);
        bottom.setPadding(0, dp(12), dp(6), 0);
        ProgressBar bar = progress(null, c.progressPercent);
        if ("completed".equals(c.status)) bar.setProgressDrawable(getResources().getDrawable(R.drawable.progress_green));
        bottom.addView(bar, new LinearLayout.LayoutParams(0, dp(10), 1));
        bottom.addView(Ui.text(ctx(), "  " + c.progressPercent + "%  ", 15, col(R.color.textPrimary), true));
        boolean ok = "active".equals(c.license);
        String label = !ok ? ("untrusted".equals(c.license) ? "Trust" : "none".equals(c.license) ? "Activate" : "Details")
            : "completed".equals(c.status) ? "Review" : "not_started".equals(c.status) ? "Start" : "Continue";
        int icon = !ok ? ("untrusted".equals(c.license) ? R.drawable.ic_shield_check : "none".equals(c.license) ? R.drawable.ic_key_round : R.drawable.ic_info)
            : "completed".equals(c.status) ? R.drawable.ic_book_open : R.drawable.ic_play;
        View go = button(null, label, icon, true, v -> {
            if (!"active".equals(c.license) && !"untrusted".equals(c.license) && !"none".equals(c.license)) details(c);
            else primaryAction(c);
        });
        bottom.addView(go, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)));
        card.addView(bottom);
        card.setOnClickListener(v -> details(c));
    }

    private void courseMenu(View anchor, final Reports.CourseSummary c) {
        androidx.appcompat.widget.PopupMenu pm = new androidx.appcompat.widget.PopupMenu(ctx(), anchor);
        final String[] items = {"Details", "License (QR)", "Remove"};
        for (int i = 0; i < items.length; i++) pm.getMenu().add(0, i, i, T.t(items[i]));
        pm.setOnMenuItemClickListener(mi -> {
            switch (mi.getItemId()) {
                case 0:
                    details(c);
                    break;
                case 1:
                    openLicense(c.courseId);
                    break;
                default:
                    remove(c);
            }
            return true;
        });
        pm.show();
    }

    private void primaryAction(Reports.CourseSummary c) {
        if ("untrusted".equals(c.license)) trustDialog(c.courseId, c.title, c.publisherFingerprint);
        else if (!"active".equals(c.license)) openLicense(c.courseId);
        else {
            Bundle a = new Bundle();
            a.putString(LearningPage.ARG_COURSE, c.courseId);
            main().show("learning", a);
        }
    }

    private void openLicense(String courseId) {
        Bundle a = new Bundle();
        a.putString(LicensePage.ARG_COURSE, courseId);
        a.putString(LicensePage.ARG_TAB, "activate");
        main().show("license", a);
    }

    /* ---------------- course list (.pcs) ---------------- */

    /**
     * The courses of the course list from the QR License Number Generator: the
     * student ticks the courses they need and installs them from the .pau
     * files in the walbong folder.
     */
    private void renderCatalog(List<Library.CatalogCourse> rows) {
        if (catalogHost == null || !isAdded()) return;
        catalogHost.removeAllViews();
        if (rows.isEmpty()) return;
        LinearLayout card = card(catalogHost, "Course list", R.drawable.ic_list_checks);
        java.util.Set<String> still = new java.util.HashSet<>();
        for (Library.CatalogCourse c : rows) if (!"this".equals(c.installed)) still.add(c.packageId);
        picked.retainAll(still);
        final MaterialButtonHolder install = new MaterialButtonHolder();
        for (int i = 0; i < rows.size(); i++) {
            final Library.CatalogCourse c = rows.get(i);
            LinearLayout line = new LinearLayout(ctx());
            line.setGravity(Gravity.CENTER_VERTICAL);
            line.setPadding(0, dp(6), 0, dp(6));
            final android.widget.CheckBox box = new android.widget.CheckBox(ctx());
            boolean installed = "this".equals(c.installed);
            box.setEnabled(!installed);
            box.setChecked(picked.contains(c.packageId));
            box.setOnCheckedChangeListener((v, on) -> {
                if (on) picked.add(c.packageId);
                else picked.remove(c.packageId);
                install.update(picked.size());
            });
            line.addView(box);
            LinearLayout text = new LinearLayout(ctx());
            text.setOrientation(LinearLayout.VERTICAL);
            text.addView(Ui.text(ctx(), c.title, 16, col(R.color.textPrimary), true));
            String price = c.price == null ? "" : "  |  " + T.t("Price") + ": " + Ui.num(c.price) + " " + c.currency;
            text.addView(Ui.text(ctx(), (c.code == null || c.code.isEmpty() ? "" : c.code + "  |  ") + "v" + c.versionLabel + "  |  " + Ui.size(c.size) + price, 13, col(R.color.textSecondary), false));
            line.addView(text, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            line.addView(installed ? chip(T.t("Installed"), R.drawable.ic_check, R.color.green, R.color.tintGreen)
                : "other".equals(c.installed) ? chip(T.t("Other version installed"), 0, R.color.amber, R.color.tintAmber)
                : chip(T.t("Not installed"), 0, R.color.textSecondary, R.color.surfaceAlt));
            if (!installed) line.setOnClickListener(v -> box.setChecked(!box.isChecked()));
            card.addView(line);
            if (i < rows.size() - 1) divider(card);
        }
        TextView from = Ui.text(ctx(), T.t("From {name}. Copy the .pau files into the walbong folder, tick the courses you need and install them.", "name", rows.get(0).issuerName), 13, col(R.color.textSecondary), false);
        from.setPadding(0, dp(8), 0, dp(4));
        card.addView(from);
        install.button = button(card, T.t("Install selected ({n})", "n", String.valueOf(picked.size())), R.drawable.ic_download, true, v -> installPicked());
        install.update(picked.size());
    }

    /** The install button, kept in step with the ticked courses. */
    private final class MaterialButtonHolder {
        com.google.android.material.button.MaterialButton button;

        void update(int n) {
            if (button == null) return;
            button.setText(T.t("Install selected ({n})", "n", String.valueOf(n)));
            button.setEnabled(n > 0);
        }
    }

    private static boolean isCourseListName(String name) {
        return name != null && !name.startsWith(".") && name.toLowerCase(java.util.Locale.ROOT).endsWith(".pcs");
    }

    /** Course lists in the walbong folder; any other place through the system file picker. */
    private void importCourseList() {
        final Activity a = requireActivity();
        Ui.run(a, () -> CourseFolderSource.list(a, CoursesPage::isCourseListName), l -> {
            if (!isAdded()) return;
            if (l.state != CourseFolderSource.State.READY || l.entries.isEmpty()) {
                pickCourseList();
                return;
            }
            final LinearLayout box = new LinearLayout(ctx());
            box.setOrientation(LinearLayout.VERTICAL);
            box.setPadding(dp(22), dp(8), dp(22), dp(4));
            final AlertDialog d = new AlertDialog.Builder(ctx()).setTitle(T.t("Import course list (.pcs)")).setView(box)
                .setNegativeButton(T.t("Close"), null)
                .setPositiveButton(T.t("Browse other location..."), (x, y) -> pickCourseList())
                .show();
            for (int i = 0; i < l.entries.size(); i++) {
                final CourseFolder.Entry e = l.entries.get(i);
                row(box, R.drawable.ic_list_checks, R.color.blue, R.color.tintBlue, e.name, l.where, null, v -> {
                    Ui.dismiss(d);
                    readCourseList(() -> CourseFolderSource.open(a.getApplicationContext(), e));
                });
                if (i < l.entries.size() - 1) divider(box);
            }
        }, null);
    }

    private void pickCourseList() {
        Intent i = new Intent(Build.VERSION.SDK_INT >= 19 ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        try {
            startActivityForResult(Intent.createChooser(i, T.t("Import course list (.pcs)")), REQ_COURSE_LIST);
        } catch (Exception e) {
            Ui.info(ctx(), "Import", T.t("No file picker is available. Copy the .pcs file into the walbong folder."));
        }
    }

    private interface StreamOpener {
        InputStream open() throws Exception;
    }

    private void readCourseList(final StreamOpener opener) {
        final Activity a = requireActivity();
        Ui.run(a, () -> {
            try (InputStream in = opener.open()) {
                if (in == null) throw new UserException("The file could not be opened.");
                return store.library.importCatalog(com.selfstudy.learningexplorer.core.Bytes.utf8(com.selfstudy.learningexplorer.core.Bytes.readAll(in, com.selfstudy.learningexplorer.core.CourseCatalog.MAX_BYTES)));
            } catch (SecurityException | java.io.FileNotFoundException e) {
                throw new UserException("The file could not be opened.");
            }
        }, c -> {
            if (!isAdded()) return;
            Ui.toast(ctx(), T.t("Course list of {name} imported: {n} course(s). Tick the courses you need and install them.", "name", c.issuerName, "n", String.valueOf(c.courses.size())));
            rebuild();
        });
    }

    /** Installs the ticked courses from the .pau files in the walbong folder. */
    private void installPicked() {
        if (picked.isEmpty()) return;
        final Context app = ctx().getApplicationContext();
        final List<String> ids = new java.util.ArrayList<>(picked);
        Ui.run(requireActivity(), () -> CourseFolderSource.list(app), l -> {
            if (!isAdded()) return;
            if (l.state != CourseFolderSource.State.READY) {
                // Access to the walbong folder first (permission or folder grant), as for "Import (.pau)".
                Ui.toast(ctx(), T.t("Allow access to the walbong folder, then tap Install selected again."));
                openCourseFolder();
                return;
            }
            final List<Library.PackageSource> files = new java.util.ArrayList<>();
            for (final CourseFolder.Entry e : l.entries)
                files.add(new Library.PackageSource() {
                    @Override
                    public String name() {
                        return e.name;
                    }

                    @Override
                    public long size() {
                        return e.size;
                    }

                    @Override
                    public InputStream open() throws Exception {
                        return CourseFolderSource.open(app, e);
                    }
                });
            runWithProgress("Install selected", "Copying and verifying the packages...", progress -> store.library.installFromCatalog(ids, files), outcomes -> {
                int ok = 0;
                StringBuilder failed = new StringBuilder();
                for (Library.InstallOutcome o : outcomes) {
                    if (o.ok) ok++;
                    else failed.append(failed.length() > 0 ? "\n\n" : "").append(o.title == null ? "" : o.title + ": ").append(T.t(o.message));
                }
                picked.clear();
                if (failed.length() > 0) Ui.info(ctx(), "Course list", (ok > 0 ? T.t("{n} course(s) installed.", "n", String.valueOf(ok)) + "\n\n" : "") + failed);
                else Ui.toast(ctx(), T.t("{n} course(s) installed.", "n", String.valueOf(ok)));
                rebuild();
                if (ok > 0) Ui.confirm(ctx(), "Activate License", T.t("Each course package is encrypted. To open a course on this computer you need a license for it, issued by your teacher or the course provider.").replace("computer", "device"),
                    "Activate License", false, () -> main().show("license", null));
            });
        }, null);
    }

    /* ---------------- details ---------------- */

    private void details(final Reports.CourseSummary c) {
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), 0);
        if (c.description != null && !c.description.isEmpty()) {
            TextView d = Ui.text(ctx(), c.description, 14, col(R.color.textSecondary), false);
            d.setPadding(0, 0, 0, dp(8));
            box.addView(d);
        }
        kv(box, "Course code", c.code == null || c.code.isEmpty() ? "-" : c.code);
        kv(box, "Author", c.author == null || c.author.isEmpty() ? "-" : c.author);
        kv(box, "Version", "v" + c.versionLabel);
        kv(box, "Size", Ui.size(c.fileSize));
        kv(box, "Imported", Ui.date(c.importedAt));
        kv(box, "License", T.t(c.licenseReason));
        kv(box, "Progress", c.progressPercent + "%");
        kv(box, "Chapters", c.chaptersCompleted + " / " + c.chapters);
        kv(box, "Sections", c.sectionsCompleted + " / " + c.sections);
        kv(box, "Assessments", String.valueOf(c.assessmentsTaken));
        kv(box, "Average score", c.averagePercent == null ? "-" : Ui.num(c.averagePercent) + "%");
        kv(box, "Publisher fingerprint", fingerprintGroups(c.publisherFingerprint));
        android.widget.ScrollView sv = new android.widget.ScrollView(ctx());
        sv.addView(box);
        final AlertDialog d = new AlertDialog.Builder(ctx()).setTitle(c.title).setView(sv)
            .setPositiveButton(T.t("active".equals(c.license) ? "Continue Learning" : "untrusted".equals(c.license) ? "Trust publisher" : "Activate License"), (x, y) -> primaryAction(c))
            .setNeutralButton(T.t("Remove"), (x, y) -> remove(c))
            .create();
        d.show();
    }

    static String fingerprintGroups(String fp) {
        if (fp == null) return "-";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < fp.length(); i += 4) {
            if (i > 0) b.append(i % 32 == 0 ? "\n" : " ");
            b.append(fp.substring(i, Math.min(fp.length(), i + 4)).toUpperCase());
        }
        return b.toString();
    }

    private void remove(final Reports.CourseSummary c) {
        Ui.confirm(ctx(), "Remove course", T.t("Remove \"{title}\" from this computer? Its package file and license are deleted; your notes and results are kept.", "title", c.title).replace("computer", "device"),
            "Remove", true, () -> async(() -> {
                store.library.remove(c.courseId);
                return true;
            }, ok -> {
                Ui.toast(ctx(), T.t("Course removed."));
                rebuild();
            }));
    }

    /* ---------------- import ---------------- */

    /**
     * Course files in the "walbong" folder of the phone's storage, the usual
     * place students copy .pau files to; any other place is reached with
     * "Browse other location..." (system file picker).
     */
    private void openCourseFolder() {
        final LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), dp(4));
        android.widget.ScrollView sv = new android.widget.ScrollView(ctx());
        sv.addView(box);
        final AlertDialog d = new AlertDialog.Builder(ctx()).setTitle(T.t("Course files in the walbong folder")).setView(sv)
            .setNeutralButton(T.t("Refresh"), null)
            .setNegativeButton(T.t("Close"), null)
            .setPositiveButton(T.t("Browse other location..."), (x, y) -> pickPackage())
            .show();
        // Refresh lists again without closing the dialog.
        d.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v -> listCourseFolder(d, box));
        listCourseFolder(d, box);
    }

    private void listCourseFolder(final AlertDialog d, final LinearLayout box) {
        box.removeAllViews();
        box.addView(Ui.spinner(ctx()));
        final Activity a = requireActivity();
        Ui.run(a, () -> CourseFolderSource.list(a), l -> {
            if (!isAdded() || !d.isShowing()) return;
            box.removeAllViews();
            renderCourseFolder(d, box, l);
        }, null);
    }

    private void renderCourseFolder(final AlertDialog d, LinearLayout box, CourseFolderSource.Listing l) {
        String copyHint = T.t("Copy course files (.pau) into the \"walbong\" folder in internal storage, then tap Refresh.");
        switch (l.state) {
            case NEED_PERMISSION:
                hint(box, T.t("Learning Explorer needs permission to read files on this device to list the course files in the walbong folder. Only .pau files are read."));
                button(box, "Allow access", R.drawable.ic_folder_open, true, v -> {
                    Ui.dismiss(d);
                    requestPermissions(CourseFolderSource.storagePermissions(), REQ_STORAGE);
                });
                return;
            case NEED_FOLDER_GRANT:
                hint(box, T.t("On this Android version, choose the walbong folder once so Learning Explorer can read the course files in it. In the folder picker, open \"walbong\" and tap \"Use this folder\"."));
                hint(box, copyHint);
                button(box, "Choose the walbong folder", R.drawable.ic_folder_open, true, v -> {
                    Ui.dismiss(d);
                    pickCourseFolder();
                });
                return;
            case FOLDER_MISSING:
                hint(box, T.t("The walbong folder was not found") + ": " + l.where);
                hint(box, copyHint);
                return;
            default:
                break;
        }
        if (l.entries.isEmpty()) {
            hint(box, T.t("No course files (.pau) in the walbong folder.") + "\n" + l.where);
            hint(box, copyHint);
            return;
        }
        hint(box, l.where);
        for (int i = 0; i < l.entries.size(); i++) {
            final CourseFolder.Entry e = l.entries.get(i);
            String sub = (e.size >= 0 ? Ui.size(e.size) : "") + (e.modified > 0 ? (e.size >= 0 ? "  ·  " : "") + java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(new java.util.Date(e.modified)) : "");
            row(box, R.drawable.ic_package, R.color.blue, R.color.tintBlue, e.name, sub, null, v -> {
                Ui.dismiss(d);
                importFolderEntry(e);
            });
            if (i < l.entries.size() - 1) divider(box);
        }
    }

    private void hint(LinearLayout box, String text) {
        TextView t = Ui.text(ctx(), text, 14, col(R.color.textSecondary), false);
        t.setPadding(0, dp(4), 0, dp(8));
        box.addView(t);
    }

    @android.annotation.TargetApi(21)
    private void pickCourseFolder() {
        try {
            startActivityForResult(CourseFolderSource.folderPicker(), REQ_FOLDER_TREE);
        } catch (Exception e) {
            Ui.info(ctx(), "Import", T.t("No file picker is available. Copy the .pau file to the Download folder and use the Downloads page."));
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQ_STORAGE || !isAdded()) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            openCourseFolder();
            return;
        }
        // Denied: explain, and lead to the app settings when Android no longer asks ("Don't ask again").
        boolean canAskAgain = shouldShowRequestPermissionRationale(Manifest.permission.READ_EXTERNAL_STORAGE);
        AlertDialog.Builder b = new AlertDialog.Builder(ctx()).setTitle(T.t("Import (.pau)"))
            .setMessage(T.t("Without file access the walbong folder cannot be listed. You can still import a course with \"Browse other location...\"."))
            .setNegativeButton(T.t("Close"), null)
            .setPositiveButton(T.t("Browse other location..."), (x, y) -> pickPackage());
        if (!canAskAgain)
            b.setNeutralButton(T.t("App settings"), (x, y) -> {
                try {
                    startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx().getPackageName())));
                } catch (Exception ignored) {
                    // no settings screen
                }
            });
        b.show();
    }

    private void importFolderEntry(final CourseFolder.Entry e) {
        final Context app = ctx().getApplicationContext();
        runWithProgress("Import (.pau)", "Copying and verifying the package...", progress -> {
            try (InputStream in = CourseFolderSource.open(app, e)) {
                return store.library.importStream(in, e.size, progress);
            }
        }, this::afterImport);
    }

    private void pickPackage() {
        Intent i = new Intent(Build.VERSION.SDK_INT >= 19 ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        try {
            startActivityForResult(Intent.createChooser(i, T.t("Import (.pau)")), REQ_IMPORT);
        } catch (Exception e) {
            Ui.info(ctx(), "Import", T.t("No file picker is available. Copy the .pau file to the Download folder and use the Downloads page."));
        }
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return;
        if (requestCode == REQ_IMPORT) importUri(data.getData());
        if (requestCode == REQ_PEM) importPem(data.getData());
        if (requestCode == REQ_COURSE_LIST) {
            final Uri uri = data.getData();
            final Context app = ctx().getApplicationContext();
            readCourseList(() -> app.getContentResolver().openInputStream(uri));
        }
        if (requestCode == REQ_FOLDER_TREE && Build.VERSION.SDK_INT >= 21) {
            try {
                CourseFolderSource.keepTree(ctx(), data.getData(), data.getFlags());
            } catch (UserException e) {
                Ui.error(ctx(), e);
                return;
            }
            openCourseFolder();
        }
    }

    /** Imports a package with a progress dialog; then asks to trust the publisher when needed. */
    void importUri(final Uri uri) {
        final Context app = ctx().getApplicationContext();
        runWithProgress("Import (.pau)", "Copying and verifying the package...", progress -> {
            long size = -1;
            try (android.database.Cursor cur = app.getContentResolver().query(uri, new String[] {android.provider.OpenableColumns.SIZE}, null, null, null)) {
                if (cur != null && cur.moveToFirst() && !cur.isNull(0)) size = cur.getLong(0);
            } catch (Exception ignored) {
                // size unknown
            }
            try (InputStream in = app.getContentResolver().openInputStream(uri)) {
                if (in == null) throw new UserException("The file could not be opened.");
                return store.library.importStream(in, size, progress);
            } catch (SecurityException | java.io.FileNotFoundException e) {
                throw new UserException("The file could not be opened.");
            }
        }, this::afterImport);
    }

    private void afterImport(Library.ImportResult r) {
        Ui.toast(ctx(), T.t(r.replaced ? "Course updated" : "Imported course") + ": " + r.title);
        if (r.untrustedFingerprint != null) trustDialog(r.courseId, r.title, r.untrustedFingerprint);
        else afterTrust(r.courseId);
        rebuild();
    }

    /** First import from a publisher: the student compares the fingerprint with the one from the teacher (SRS 10). */
    private void trustDialog(final String courseId, String title, String fingerprint) {
        TextView msg = Ui.text(ctx(), T.t("\"{title}\" is signed by a publisher this computer does not know yet.", "title", title).replace("computer", "device")
            + "\n\n" + T.t("Publisher fingerprint") + ":\n" + fingerprintGroups(fingerprint) + "\n\n"
            + T.t("Compare it with the fingerprint your teacher gave you. Trust it only if they are identical."), 15, col(R.color.textPrimary), false);
        msg.setPadding(dp(22), dp(10), dp(22), 0);
        msg.setTypeface(android.graphics.Typeface.MONOSPACE);
        new AlertDialog.Builder(ctx()).setTitle(T.t("Trust this course publisher?")).setView(msg)
            .setNegativeButton(T.t("Cancel"), null)
            .setNeutralButton(T.t("Import key (.pem)"), (x, y) -> pickPem())
            .setPositiveButton(T.t("Trust publisher"), (x, y) -> async(() -> {
                store.library.trustPackagePublisher(courseId);
                return true;
            }, ok -> {
                Ui.toast(ctx(), T.t("Publisher trusted."));
                rebuild();
                afterTrust(courseId);
            })).show();
    }

    private void afterTrust(final String courseId) {
        async(() -> store.licenses.status(courseId), info -> {
            if (info != null && "active".equals(info.state)) return;
            Ui.confirm(ctx(), "Activate License", T.t("Each course package is encrypted. To open a course on this computer you need a license for it, issued by your teacher or the course provider.").replace("computer", "device"),
                "Activate License", false, () -> openLicense(courseId));
        });
    }

    private void pickPem() {
        Intent i = new Intent(Build.VERSION.SDK_INT >= 19 ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        startActivityForResult(Intent.createChooser(i, T.t("Import key (.pem)")), REQ_PEM);
    }

    private void importPem(final Uri uri) {
        final Activity a = requireActivity();
        Ui.run(a, () -> {
            try (InputStream in = a.getContentResolver().openInputStream(uri)) {
                if (in == null) throw new UserException("The file could not be opened.");
                return store.library.importPublisherPem(new String(com.selfstudy.learningexplorer.core.Bytes.readAll(in, 64 * 1024), "UTF-8"), "Imported key");
            }
        }, fp -> {
            if (!isAdded()) return;
            Ui.toast(ctx(), T.t("Publisher key imported."));
            rebuild();
        });
    }
}
