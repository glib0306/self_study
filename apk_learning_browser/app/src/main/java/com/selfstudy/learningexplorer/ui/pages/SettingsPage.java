package com.selfstudy.learningexplorer.ui.pages;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.text.InputType;
import android.view.ViewGroup;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;

import com.selfstudy.learningexplorer.App;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.CourseFolder;
import com.selfstudy.learningexplorer.core.ScoreRules;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.SecretBox;
import com.selfstudy.learningexplorer.data.Settings;
import com.selfstudy.learningexplorer.data.Student;
import com.selfstudy.learningexplorer.data.SyncFiles;
import com.selfstudy.learningexplorer.ui.CourseFolderSource;
import com.selfstudy.learningexplorer.ui.FaceActivity;
import com.selfstudy.learningexplorer.ui.FaceEngine;
import com.selfstudy.learningexplorer.ui.Media;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

import org.json.JSONObject;

import java.io.File;
import java.io.InputStream;
import java.util.List;

/** Preferences of Learning Explorer on this device, security, learning-score rules and account. */
public final class SettingsPage extends Page {
    private static final int REQ_STORAGE = 71;
    private static final int REQ_FOLDER_TREE = 72;
    private static final int REQ_SAVE_SYNC = 73;
    private static final int REQ_STATUS_FILE = 74;
    /** What to continue with after a permission or folder grant: export, export_all or status. */
    private String pendingSync;
    @Override
    protected String[] menuItems() {
        return new String[] {"Audit log", "Sign out"};
    }

    @Override
    protected boolean onMenuItem(String item) {
        if ("Audit log".equals(item)) auditLog();
        else if ("Sign out".equals(item)) main().signOut();
        else return false;
        return true;
    }

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("Settings", R.drawable.ic_settings));
        LinearLayout b = scrollBody(root);
        final Settings s = store.settings();
        final Student me = store.student();
        banner(b, bannerIcon(R.drawable.ic_settings), T.t("Application Settings"), T.t("Configure your Learning Explorer"), R.drawable.ic_database);

        LinearLayout gen = group(b, "General", R.drawable.ic_settings);
        settingRow(gen, R.drawable.ic_user, "Student Name", me.displayName,
            v -> Ui.prompt(ctx(), "Student Name", null, me.displayName, false, 1, name -> async(() -> store.accounts.updateProfile(name), x -> rebuild())));
        settingRow(gen, R.drawable.ic_log_in, "Username", me.username, null);
        String[][] languages = {{"system", "Device language"}, {"en", "English"}, {"zh-CN", "简体中文 (Simplified Chinese)"}};
        settingRow(gen, R.drawable.ic_globe, "Language / 语言", T.t(label(languages, s.language)), v -> choose("Language / 语言", languages, s.language, id -> {
            Settings n = store.settings();
            n.language = id;
            store.saveSettings(n);
            T.init(ctx());
            requireActivity().recreate();
        }));
        String[][] themes = {{"light", "Light"}, {"dark", "Dark"}, {"system", "System Default"}};
        settingRow(gen, R.drawable.ic_palette, "Theme", T.t(label(themes, s.theme)), v -> choose("Theme", themes, s.theme, id -> {
            Settings n = store.settings();
            n.theme = id;
            store.saveSettings(n);
            App.applyTheme(id);
            requireActivity().recreate();
        }));
        settingRow(gen, R.drawable.ic_calendar, "Date & Time Format", Ui.dateTime(com.selfstudy.learningexplorer.core.LicenseToken.isoNow()), v -> {
            try {
                startActivity(new Intent(android.provider.Settings.ACTION_DATE_SETTINGS));
            } catch (Exception e) {
                Ui.info(ctx(), "Date & Time Format", T.t("Dates and times follow the format of the device language."));
            }
        });

        LinearLayout sec = group(b, "Account & Security", R.drawable.ic_shield);
        settingRow(sec, R.drawable.ic_user, "Authentication", T.t(me.hasFace && s.faceLoginEnabled ? "Password + Face" : "Password"), v -> faceOptions(me, s));
        settingRow(sec, R.drawable.ic_lock, "Change password", null, v -> changePassword());
        if (FaceEngine.supported()) {
            settingRow(sec, R.drawable.ic_scan_face, "Face Authentication", me.hasFace ? T.t("Set up") + " · " + Ui.date(me.faceConsentAt) : T.t("Not set up"), v -> faceOptions(me, s));
            switchRow(sec, R.drawable.ic_shield_check, "Allow face sign-in on this device", s.faceLoginEnabled, on -> {
                Settings n = store.settings();
                n.faceLoginEnabled = on;
                store.saveSettings(n);
                rebuild();
            });
            if (s.faceLoginEnabled) {
                final double[] steps = {0.40, 0.45, 0.50, 0.55, 0.60};
                String[][] labels = new String[steps.length][];
                String sel = "0.50";
                for (int i = 0; i < steps.length; i++) {
                    String id = String.format(java.util.Locale.ROOT, "%.2f", steps[i]);
                    labels[i] = new String[] {id, id + (i == 0 ? "  (" + T.t("Stricter") + ")" : i == steps.length - 1 ? "  (" + T.t("More tolerant") + ")" : i == 2 ? "  (" + T.t("Default") + ")" : "")};
                    if (Math.abs(steps[i] - s.faceThreshold) < 0.001) sel = id;
                }
                settingRow(sec, R.drawable.ic_gauge, "Match strictness", label(labels, sel), v -> choose("Match strictness", labels, String.format(java.util.Locale.ROOT, "%.2f", s.faceThreshold), id -> {
                    Settings n = store.settings();
                    n.faceThreshold = Double.parseDouble(id);
                    store.saveSettings(n);
                    rebuild();
                }));
            }
        } else sec.addView(Ui.text(ctx(), T.t("Face recognition needs Android 5.0 or newer. Use your password on this device."), 13, col(R.color.amber), false));
        note(sec, T.t("Face sign-in has no liveness check, so a photo of you might be accepted. Keep your password private.") + " " + T.t("Stored only as salted scrypt hashes") + " (" + T.t("Passwords") + ").");

        LinearLayout learn = group(b, "Course & Learning", R.drawable.ic_book_open);
        settingRow(learn, R.drawable.ic_download, "Course Storage Location", T.t("Internal storage"), v -> storageInfo());
        switchRow(learn, R.drawable.ic_check_circle_2, "Show correct answers after checking a practice question", s.revealAnswers, on -> {
            Settings n = store.settings();
            n.revealAnswers = on;
            store.saveSettings(n);
        });
        switchRow(learn, R.drawable.ic_sticky_note, "Enable learning notes", s.notesEnabled, on -> {
            Settings n = store.settings();
            n.notesEnabled = on;
            store.saveSettings(n);
        });
        String[][] sizes = {{"90", "90%"}, {"100", "100%"}, {"115", "115%"}, {"130", "130%"}, {"150", "150%"}};
        settingRow(learn, R.drawable.ic_type, "Reading text size", s.readerFontPercent + "%", v -> choose("Reading text size", sizes, String.valueOf(s.readerFontPercent), id -> {
            Settings n = store.settings();
            n.readerFontPercent = Integer.parseInt(id);
            store.saveSettings(n);
            rebuild();
        }));
        ScoreRules r = s.scoreRules;
        settingRow(learn, R.drawable.ic_star, "Learning score rules", signed(r.sectionCompleted) + " / " + signed(r.examPassed) + " …", v -> rulesDialog());

        LinearLayout dev = group(b, "License & Device", R.drawable.ic_qr_code);
        settingRow(dev, R.drawable.ic_smartphone, "Device Binding", store.deviceId, v -> openLicense("device"));
        settingRow(dev, R.drawable.ic_unlink, "Unbind Device", null, v -> openLicense("status"));
        settingRow(dev, R.drawable.ic_scan, "QR License Verification", null, v -> openLicense("activate"));

        syncCard(b);

        LinearLayout sys = group(b, "System", R.drawable.ic_database);
        settingRow(sys, R.drawable.ic_database, "Local Database (SQLite)", T.t("Manage"), v -> databaseInfo());
        settingRow(sys, R.drawable.ic_trash_2, "Clear Cache", Ui.size(store.library.cacheBytes()), v -> {
            store.library.lockAll();
            Media.clearTemp(ctx());
            Ui.toast(ctx(), T.t("Cache cleared."));
            rebuild();
        });
        settingRow(sys, R.drawable.ic_file_text, "Audit log", null, v -> auditLog());
        settingRow(sys, R.drawable.ic_info, "About", "v" + com.selfstudy.learningexplorer.BuildConfig.VERSION_NAME, v -> main().show("about", null));

        LinearLayout acc = group(b, "Account", R.drawable.ic_user);
        settingRow(acc, R.drawable.ic_log_out, "Sign out", null, v -> main().signOut());
        TextView del = settingRow(acc, R.drawable.ic_trash_2, "Delete my account", null, v -> Ui.prompt(ctx(), "Delete account",
            T.t("This deletes your account and all of your learning progress, notes, results and learning score on this computer. It cannot be undone.").replace("computer", "device"), "", true, 1,
            pw -> async(() -> {
                store.accounts.deleteAccount(pw);
                return true;
            }, ok -> main().signOut())));
        ((TextView) ((LinearLayout) del.getParent()).getChildAt(1)).setTextColor(col(R.color.red));
    }

    private void note(LinearLayout group, String text) {
        TextView t = Ui.text(ctx(), text, 12, col(R.color.textSecondary), false);
        t.setPadding(dp(2), dp(4), dp(2), dp(8));
        group.addView(t);
    }

    private static String label(String[][] options, String id) {
        for (String[] o : options) if (o[0].equals(id)) return o[1];
        return options[0][1];
    }

    private interface OnChoice {
        void chosen(String id);
    }

    private void choose(String title, String[][] options, String current, OnChoice l) {
        String[] labels = new String[options.length];
        int sel = 0;
        for (int i = 0; i < options.length; i++) {
            labels[i] = T.t(options[i][1]);
            if (options[i][0].equals(current)) sel = i;
        }
        final int selected = sel;
        new AlertDialog.Builder(ctx()).setTitle(T.t(title)).setSingleChoiceItems(labels, sel, (d, w) -> {
            d.dismiss();
            if (w != selected) l.chosen(options[w][0]);
        }).setNegativeButton(T.t("Cancel"), null).show();
    }

    private void openLicense(String tab) {
        android.os.Bundle a = new android.os.Bundle();
        a.putString(LicensePage.ARG_TAB, tab);
        main().show("license", a);
    }

    /** Face sign-in: set up (again) or delete the face data. */
    private void faceOptions(Student me, Settings s) {
        if (!FaceEngine.supported()) {
            Ui.info(ctx(), "Face Authentication", T.t("Face recognition needs Android 5.0 or newer. Use your password on this device."));
            return;
        }
        if (!s.faceLoginEnabled) {
            Ui.info(ctx(), "Face Authentication", T.t("Turn on \"Allow face sign-in on this device\" first."));
            return;
        }
        if (!me.hasFace) {
            startActivity(new Intent(ctx(), FaceActivity.class).putExtra(FaceActivity.EXTRA_MODE, FaceActivity.MODE_ENROLL));
            return;
        }
        new AlertDialog.Builder(ctx()).setTitle(T.t("Face Authentication")).setItems(new String[] {T.t("Set up again"), T.t("Delete face data")}, (d, w) -> {
            if (w == 0) startActivity(new Intent(ctx(), FaceActivity.class).putExtra(FaceActivity.EXTRA_MODE, FaceActivity.MODE_ENROLL));
            else Ui.confirm(ctx(), "Delete face data", T.t("Delete your face template from this computer? You can set it up again later.").replace("computer", "device"),
                "Delete", true, () -> async(() -> store.accounts.removeFace(), x -> {
                    Ui.toast(ctx(), T.t("Face data deleted."));
                    rebuild();
                }));
        }).setNegativeButton(T.t("Cancel"), null).show();
    }

    private void storageInfo() {
        async(() -> {
            long courses = 0;
            File[] files = store.coursesDir.listFiles();
            if (files != null) for (File f : files) courses += f.length();
            return courses;
        }, size -> Ui.info(ctx(), "Course Storage Location", T.t("Course Package Location") + ":\n" + store.coursesDir.getAbsolutePath() + "\n\n" + T.t("Courses") + ": " + Ui.size(size)
            + "\n\n" + T.t("Course packages are kept encrypted in the app's private storage.")));
    }

    private void databaseInfo() {
        async(() -> {
            SecretBox.Level level = store.secrets.level();
            File db = ctx().getDatabasePath("learning-explorer.db");
            return new String[] {store.db.integrityCheck(), Ui.size(db.length()), String.valueOf(store.outbox.total()),
                level == SecretBox.Level.KEYSTORE ? "Android Keystore (AES-256)" : level == SecretBox.Level.KEYSTORE_WRAPPED ? "Android Keystore (RSA-wrapped AES-256)" : T.t("App sandbox only (Android 4.1/4.2)")};
        }, v -> {
            LinearLayout box = new LinearLayout(ctx());
            box.setOrientation(LinearLayout.VERTICAL);
            box.setPadding(dp(22), dp(8), dp(22), 0);
            kv(box, "Database check", v[0]);
            kv(box, "Size", v[1]);
            kv(box, "Recorded changes", v[2]);
            kv(box, "Data protection", v[3]);
            kv(box, "Memory cache", Ui.size(store.library.cacheBytes()));
            new AlertDialog.Builder(ctx()).setTitle(T.t("Local Database (SQLite)")).setView(box).setPositiveButton(T.t("OK"), null)
                .setNeutralButton(T.t("Clear Cache"), (d, w) -> {
                    store.library.lockAll();
                    Media.clearTemp(ctx());
                    Ui.toast(ctx(), T.t("Cache cleared."));
                }).show();
        });
    }

    /** The learning score rules (read-only summary), with Edit. */
    private void rulesDialog() {
        ScoreRules r = store.settings().scoreRules;
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), 0);
        box.addView(Ui.text(ctx(), T.t("Every student starts with {n} points. These rules decide how the learning score changes. Changes apply to future activities only and are recorded in the audit log.", "n", ScoreRules.INITIAL_SCORE), 13, col(R.color.textSecondary), false));
        kv(box, "Section completed", signed(r.sectionCompleted));
        kv(box, "Practice correct / wrong", signed(r.practiceCorrect) + " / " + signed(r.practiceWrong));
        kv(box, "Assessment passed / failed", signed(r.examPassed) + " / " + signed(r.examFailed));
        kv(box, "Perfect assessment bonus", signed(r.examPerfect));
        kv(box, "Points per % above passing", Ui.num(r.examPercentFactor));
        kv(box, "Score range", r.minScore + " – " + r.maxScore);
        kv(box, "First attempt only", T.t(r.firstAttemptOnly ? "On" : "Off"));
        android.widget.ScrollView sv = new android.widget.ScrollView(ctx());
        sv.addView(box);
        new AlertDialog.Builder(ctx()).setTitle(T.t("Learning score rules")).setView(sv).setNegativeButton(T.t("Close"), null).setPositiveButton(T.t("Edit"), (d, w) -> editRules()).show();
    }

    private static String signed(int v) {
        return (v > 0 ? "+" : "") + v;
    }

    private void changePassword() {
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), 0);
        final EditText cur = pw(box, "Current password");
        final EditText next = pw(box, "New password");
        final EditText conf = pw(box, "Confirm password");
        new AlertDialog.Builder(ctx()).setTitle(T.t("Change password")).setView(box).setNegativeButton(T.t("Cancel"), null).setPositiveButton(T.t("Save"), (d, w) -> {
            if (!next.getText().toString().equals(conf.getText().toString())) {
                Ui.info(ctx(), "Change password", T.t("The passwords do not match."));
                return;
            }
            async(() -> {
                store.accounts.changePassword(cur.getText().toString(), next.getText().toString());
                return true;
            }, ok -> Ui.toast(ctx(), T.t("Password changed.")));
        }).show();
    }

    private EditText pw(LinearLayout box, String hint) {
        EditText e = new EditText(ctx());
        e.setHint(T.t(hint));
        e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(e);
        return e;
    }

    private void editRules() {
        final ScoreRules r = store.settings().scoreRules;
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), 0);
        final String[][] fields = {
            {"sectionCompleted", "Section completed", String.valueOf(r.sectionCompleted)},
            {"practiceCorrect", "Practice correct", String.valueOf(r.practiceCorrect)},
            {"practiceWrong", "Practice wrong", String.valueOf(r.practiceWrong)},
            {"examPassed", "Assessment passed", String.valueOf(r.examPassed)},
            {"examFailed", "Assessment failed", String.valueOf(r.examFailed)},
            {"examPerfect", "Perfect assessment bonus", String.valueOf(r.examPerfect)},
            {"examPercentFactor", "Points per % above passing", Ui.num(r.examPercentFactor)},
            {"minScore", "Minimum score", String.valueOf(r.minScore)},
            {"maxScore", "Maximum score", String.valueOf(r.maxScore)}
        };
        final EditText[] inputs = new EditText[fields.length];
        for (int i = 0; i < fields.length; i++) {
            box.addView(Ui.text(ctx(), T.t(fields[i][1]), 13, col(R.color.textSecondary), false));
            EditText e = new EditText(ctx());
            e.setText(fields[i][2]);
            e.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_SIGNED | InputType.TYPE_NUMBER_FLAG_DECIMAL);
            inputs[i] = e;
            box.addView(e);
        }
        final CheckBox first = new CheckBox(ctx());
        first.setText(T.t("Only the first attempt of a practice question or assessment changes the score"));
        first.setChecked(r.firstAttemptOnly);
        box.addView(first);
        ScrollView sv = new ScrollView(ctx());
        sv.addView(box);
        new AlertDialog.Builder(ctx()).setTitle(T.t("Learning score rules")).setView(sv).setNegativeButton(T.t("Cancel"), null)
            .setNeutralButton(T.t("Defaults"), (d, w) -> saveRules(ScoreRules.defaults().toJson()))
            .setPositiveButton(T.t("Save rules"), (d, w) -> {
                try {
                    JSONObject o = new JSONObject();
                    for (int i = 0; i < fields.length; i++) o.put(fields[i][0], Double.parseDouble(inputs[i].getText().toString().trim()));
                    o.put("firstAttemptOnly", first.isChecked());
                    saveRules(o);
                } catch (Exception e) {
                    Ui.error(ctx(), new UserException("Enter numbers only."));
                }
            }).show();
    }

    private void saveRules(JSONObject o) {
        async(() -> {
            ScoreRules n = ScoreRules.validate(o, store.settings().scoreRules);
            Settings s = store.settings();
            s.scoreRules = n;
            store.saveSettings(s);
            store.audit("score_rules", "settings", null, n.toJson().toString());
            return true;
        }, ok -> {
            Ui.toast(ctx(), T.t("Learning score rules saved."));
            rebuild();
        });
    }

    private void auditLog() {
        async(() -> store.db.rows("SELECT at, username, action, entity_type, detail FROM audit_log ORDER BY id DESC LIMIT 100"), (List<ContentValues> rows) -> {
            StringBuilder b = new StringBuilder();
            for (ContentValues r : rows)
                b.append(Ui.dateTime(r.getAsString("at"))).append("  ").append(r.getAsString("username") == null ? "-" : r.getAsString("username")).append("\n  ")
                    .append(r.getAsString("action")).append(" · ").append(r.getAsString("entity_type")).append(r.getAsString("detail") == null || r.getAsString("detail").isEmpty() ? "" : " · " + r.getAsString("detail")).append("\n\n");
            TextView t = Ui.text(ctx(), b.length() == 0 ? "-" : b.toString(), 12, col(R.color.textPrimary), false);
            t.setPadding(dp(20), dp(8), dp(20), 0);
            t.setTextIsSelectable(true);
            ScrollView sv = new ScrollView(ctx());
            sv.addView(t);
            new AlertDialog.Builder(ctx()).setTitle(T.t("Audit log")).setView(sv).setPositiveButton(T.t("OK"), null).show();
        });
    }

    /* ---------------- synchronization (file exchange, SRS 7.4) ---------------- */

    private void syncCard(LinearLayout b) {
        LinearLayout sync = group(b, "Synchronization", R.drawable.ic_refresh_cw);
        settingRow(sync, R.drawable.ic_info, "Status", T.t("File exchange (no sync server)"), v -> Ui.info(ctx(), "Synchronization",
            T.t("There is no sync server. Export your profiles, license activations, learning progress, results and learning scores to a synchronization file (.slspsync) and give it to your administrator. Import the license status files (.slspstatus) you receive from them.")));
        final TextView name = settingRow(sync, R.drawable.ic_smartphone, "Device name", "", v -> Ui.prompt(ctx(), "Device name", T.t("Shown to the administrator in synchronization files. Leave empty to use the device model."),
            store.settings().deviceName, false, 0, n -> {
                Settings s = store.settings();
                s.deviceName = Settings.deviceName(n);
                store.saveSettings(s);
                rebuild();
            }));
        final TextView pending = settingRow(sync, R.drawable.ic_clock, "Waiting to export", "", null);
        final TextView last = settingRow(sync, R.drawable.ic_history, "Last export", "", null);
        final TextView status = settingRow(sync, R.drawable.ic_shield_check, "Last license status import", "", null);
        async(() -> new String[] {store.sync.deviceName(), String.valueOf(store.outbox.pending()), store.sync.lastExportAt(), store.sync.lastStatusImportAt()}, v -> {
            name.setText(v[0]);
            pending.setText(v[1]);
            last.setText(v[2] == null ? T.t("Never") : Ui.dateTime(v[2]));
            status.setText(v[3] == null ? T.t("Never") : Ui.dateTime(v[3]));
        });
        settingRow(sync, R.drawable.ic_upload, "Export sync file (.slspsync)", null, v -> exportToFolder(false));
        settingRow(sync, R.drawable.ic_share_2, "Share...", null, v -> shareSync());
        settingRow(sync, R.drawable.ic_download, "Import license status (.slspstatus)", null, v -> openStatusFolder());
        settingRow(sync, R.drawable.ic_refresh_cw, "Export all again", null, v -> Ui.confirm(ctx(), "Export all again",
            T.t("Write all recorded changes again, including those already exported, into a new synchronization file? Use this when an earlier file was lost."), "Export", false, () -> exportToFolder(true)));
    }

    /** Asks for what writing (or reading) the walbong folder needs; true when it can be used now. */
    private boolean folderReady(String action, boolean write) {
        CourseFolderSource.State st = write ? CourseFolderSource.writeState(ctx())
            : !CourseFolderSource.usesFolderGrant() && !CourseFolderSource.hasReadPermission(ctx()) ? CourseFolderSource.State.NEED_PERMISSION : CourseFolderSource.State.READY;
        if (st == CourseFolderSource.State.READY) return true;
        pendingSync = action;
        if (st == CourseFolderSource.State.NEED_PERMISSION) {
            requestPermissions(CourseFolderSource.storagePermissions(), REQ_STORAGE);
            return false;
        }
        new AlertDialog.Builder(ctx()).setTitle(T.t("Synchronization"))
            .setMessage(T.t("On this Android version, choose the walbong folder once so Learning Explorer can save synchronization files in it. In the folder picker, open \"walbong\" and tap \"Use this folder\"."))
            .setNegativeButton(T.t("Cancel"), null)
            .setPositiveButton(T.t("Choose the walbong folder"), (x, y) -> pickFolder()).show();
        return false;
    }

    @android.annotation.TargetApi(21)
    private void pickFolder() {
        try {
            startActivityForResult(CourseFolderSource.folderPicker(), REQ_FOLDER_TREE);
        } catch (Exception e) {
            Ui.info(ctx(), "Synchronization", T.t("No file picker is available on this device."));
        }
    }

    private void continuePending() {
        String a = pendingSync;
        pendingSync = null;
        if ("export".equals(a)) exportToFolder(false);
        else if ("export_all".equals(a)) exportToFolder(true);
        else if ("status".equals(a)) openStatusFolder();
    }

    /** Writes a .slspsync file into the walbong folder; the changes count as exported once it is complete. */
    private void exportToFolder(final boolean all) {
        if (!folderReady(all ? "export_all" : "export", true)) return;
        final Context app = ctx().getApplicationContext();
        runWithProgress("Export sync file (.slspsync)", "Writing the synchronization file...", progress -> {
            SyncFiles.Export e = store.sync.begin(all);
            e.location = CourseFolderSource.writeFile(app, e.fileName, out -> store.sync.write(e, out));
            store.sync.finish(e);
            return e;
        }, this::exported);
    }

    private void exported(SyncFiles.Export e) {
        String msg = T.t("{n} changes were written to the synchronization file.", "n", e.changes) + "\n\n" + (e.location == null ? e.fileName : e.location);
        if (e.remaining > 0) msg += "\n\n" + T.t("{n} more changes did not fit into this file. Export again to write them.", "n", e.remaining);
        msg += "\n\n" + T.t("Give this file to your administrator to import into the QR License Generator.");
        Ui.info(ctx(), "Export sync file (.slspsync)", msg);
        rebuild();
    }

    /** "Share...": the student chooses where to save the file (another app or folder); Android 4.1-4.3 sends it from the walbong folder. */
    private void shareSync() {
        if (Build.VERSION.SDK_INT >= 19) {
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(CourseFolderSource.BINARY)
                .putExtra(Intent.EXTRA_TITLE, SyncFiles.syncFileName(store.deviceId, System.currentTimeMillis()));
            try {
                startActivityForResult(i, REQ_SAVE_SYNC);
            } catch (Exception e) {
                Ui.info(ctx(), "Synchronization", T.t("No file picker is available on this device."));
            }
            return;
        }
        final Context app = ctx().getApplicationContext();
        runWithProgress("Export sync file (.slspsync)", "Writing the synchronization file...", progress -> {
            SyncFiles.Export e = store.sync.begin(false);
            e.location = CourseFolderSource.writeFile(app, e.fileName, out -> store.sync.write(e, out));
            store.sync.finish(e);
            return e;
        }, e -> {
            rebuild();
            Intent send = new Intent(Intent.ACTION_SEND).setType(CourseFolderSource.BINARY).putExtra(Intent.EXTRA_STREAM, Uri.fromFile(new File(e.location)));
            try {
                startActivity(Intent.createChooser(send, T.t("Share...")));
            } catch (Exception ex) {
                exported(e);
            }
        });
    }

    private void saveSyncTo(final Uri uri) {
        final Context app = ctx().getApplicationContext();
        runWithProgress("Export sync file (.slspsync)", "Writing the synchronization file...", progress -> {
            SyncFiles.Export e = store.sync.begin(false);
            CourseFolderSource.writeUri(app, uri, out -> store.sync.write(e, out));
            store.sync.finish(e);
            e.location = null;
            return e;
        }, this::exported);
    }

    /** License status files (.slspstatus) in the walbong folder, plus "Browse..." for any other place. */
    private void openStatusFolder() {
        if (!folderReady("status", false)) return;
        final LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), dp(4));
        ScrollView sv = new ScrollView(ctx());
        sv.addView(box);
        final AlertDialog d = new AlertDialog.Builder(ctx()).setTitle(T.t("License status files in the walbong folder")).setView(sv)
            .setNeutralButton(T.t("Refresh"), null)
            .setNegativeButton(T.t("Close"), null)
            .setPositiveButton(T.t("Browse..."), (x, y) -> pickStatusFile())
            .show();
        d.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v -> listStatusFiles(d, box));
        listStatusFiles(d, box);
    }

    private void listStatusFiles(final AlertDialog d, final LinearLayout box) {
        box.removeAllViews();
        box.addView(Ui.spinner(ctx()));
        final Activity a = requireActivity();
        Ui.run(a, () -> CourseFolderSource.list(a, SyncFiles::isStatusFileName), l -> {
            if (!isAdded() || !d.isShowing()) return;
            box.removeAllViews();
            renderStatusFiles(d, box, l);
        }, null);
    }

    private void renderStatusFiles(final AlertDialog d, LinearLayout box, CourseFolderSource.Listing l) {
        String copyHint = T.t("Copy the license status file (.slspstatus) from your administrator into the \"walbong\" folder in internal storage, then tap Refresh.");
        switch (l.state) {
            case NEED_PERMISSION:
                hint(box, T.t("Learning Explorer needs permission to read files on this device to list the files in the walbong folder."));
                button(box, "Allow access", R.drawable.ic_folder_open, true, v -> {
                    Ui.dismiss(d);
                    pendingSync = "status";
                    requestPermissions(CourseFolderSource.storagePermissions(), REQ_STORAGE);
                });
                return;
            case NEED_FOLDER_GRANT:
                hint(box, T.t("On this Android version, choose the walbong folder once so Learning Explorer can read the files in it. In the folder picker, open \"walbong\" and tap \"Use this folder\"."));
                button(box, "Choose the walbong folder", R.drawable.ic_folder_open, true, v -> {
                    Ui.dismiss(d);
                    pendingSync = "status";
                    pickFolder();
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
            hint(box, T.t("No license status files (.slspstatus) in the walbong folder.") + "\n" + l.where);
            hint(box, copyHint);
            return;
        }
        hint(box, l.where);
        for (int i = 0; i < l.entries.size(); i++) {
            final CourseFolder.Entry e = l.entries.get(i);
            String sub = (e.size >= 0 ? Ui.size(e.size) : "") + (e.modified > 0 ? (e.size >= 0 ? "  ·  " : "") + java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(new java.util.Date(e.modified)) : "");
            row(box, R.drawable.ic_shield_check, R.color.blue, R.color.tintBlue, e.name, sub, null, v -> {
                Ui.dismiss(d);
                final Context app = ctx().getApplicationContext();
                importStatus(() -> CourseFolderSource.open(app, e));
            });
            if (i < l.entries.size() - 1) divider(box);
        }
    }

    private void hint(LinearLayout box, String text) {
        TextView t = Ui.text(ctx(), text, 14, col(R.color.textSecondary), false);
        t.setPadding(0, dp(4), 0, dp(8));
        box.addView(t);
    }

    private void pickStatusFile() {
        Intent i = new Intent(Build.VERSION.SDK_INT >= 19 ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        try {
            startActivityForResult(Intent.createChooser(i, T.t("Import license status (.slspstatus)")), REQ_STATUS_FILE);
        } catch (Exception e) {
            Ui.info(ctx(), "Synchronization", T.t("No file picker is available on this device."));
        }
    }

    private interface Source {
        InputStream open() throws Exception;
    }

    private void importStatus(final Source source) {
        runWithProgress("Import license status (.slspstatus)", "Verifying the license status file...", progress -> {
            try (InputStream in = source.open()) {
                if (in == null) throw new UserException("The file could not be opened.");
                return store.sync.importStatus(in);
            } catch (SecurityException | java.io.FileNotFoundException e) {
                throw new UserException("The file could not be opened.");
            }
        }, s -> {
            StringBuilder m = new StringBuilder();
            m.append(T.t("Issued by")).append(": ").append(s.issuer == null || s.issuer.isEmpty() ? "-" : s.issuer).append("\n\n");
            m.append(T.t("Applied")).append(": ").append(s.applied).append("\n");
            m.append(T.t("Older (ignored)")).append(": ").append(s.older).append("\n");
            m.append(T.t("Unknown license")).append(": ").append(s.unknown).append("\n");
            m.append(T.t("Out of scope")).append(": ").append(s.outOfScope);
            if (s.invalid > 0) m.append("\n").append(T.t("Invalid entries")).append(": ").append(s.invalid);
            if (s.blocked > 0) m.append("\n\n").append(T.t("{n} licenses on this device were revoked or deactivated by the administrator. Their courses are blocked.", "n", s.blocked));
            if (s.unblocked > 0) m.append("\n\n").append(T.t("{n} licenses on this device are active again.", "n", s.unblocked));
            Ui.info(ctx(), "Import license status (.slspstatus)", m.toString());
            rebuild();
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQ_STORAGE || !isAdded()) return;
        boolean granted = results.length > 0;
        for (int r : results) granted &= r == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            continuePending();
            return;
        }
        pendingSync = null;
        boolean canAskAgain = shouldShowRequestPermissionRationale(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        AlertDialog.Builder b = new AlertDialog.Builder(ctx()).setTitle(T.t("Synchronization"))
            .setMessage(T.t("Without file access the walbong folder cannot be used. You can still use \"Share...\" to save the synchronization file and \"Browse...\" to import a license status file."))
            .setPositiveButton(T.t("Close"), null);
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

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            if (requestCode == REQ_FOLDER_TREE) pendingSync = null;
            return;
        }
        final Uri uri = data.getData();
        if (requestCode == REQ_SAVE_SYNC) saveSyncTo(uri);
        else if (requestCode == REQ_STATUS_FILE) {
            final Context app = ctx().getApplicationContext();
            importStatus(() -> app.getContentResolver().openInputStream(uri));
        } else if (requestCode == REQ_FOLDER_TREE && Build.VERSION.SDK_INT >= 21) {
            try {
                CourseFolderSource.keepTree(ctx(), uri, data.getFlags());
            } catch (UserException e) {
                pendingSync = null;
                Ui.error(ctx(), e);
                return;
            }
            if (("export".equals(pendingSync) || "export_all".equals(pendingSync)) && CourseFolderSource.writeState(ctx()) != CourseFolderSource.State.READY) {
                pendingSync = null;
                Ui.info(ctx(), "Synchronization", T.t("Learning Explorer was not allowed to save files in this folder. Choose the walbong folder again, or use \"Share...\"."));
                return;
            }
            continuePending();
        }
    }
}
