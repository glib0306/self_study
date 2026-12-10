package com.selfstudy.learningexplorer.ui.pages;

import android.graphics.Color;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;

import com.selfstudy.learningexplorer.BuildConfig;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.ui.FaceEngine;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

/**
 * About (mockup "about"): app banner, application facts, the main features
 * (each opens its page), user manual, license information, a check for newer
 * course packages on this device, and system information.
 */
public final class AboutPage extends Page {
    private static final String[][] THIRD_PARTY = {
        {"AndroidX AppCompat / Material Components", "1.0", "Apache-2.0"},
        {"ZXing (QR codes)", "3.3.3", "Apache-2.0"},
        {"face-api (@vladmandic) / TensorFlow.js", "1.7.15", "MIT / Apache-2.0"},
        {"KaTeX", "0.16.9", "MIT"},
        {"Lucide icons", "0.263.1", "ISC"}
    };
    private static final Object[][] FEATURES = {
        {"Course Learning", R.drawable.ic_book_open, "learning"},
        {"Assessments & Exams", R.drawable.ic_clipboard_check, "assessments"},
        {"Results & Reports", R.drawable.ic_bar_chart_3, "results"},
        {"License (QR)", R.drawable.ic_qr_code, "license"},
        {"Downloads (.pau)", R.drawable.ic_download, "downloads"},
        {"Settings", R.drawable.ic_settings, "settings"}
    };

    @Override
    protected String[] menuItems() {
        return new String[] {"User Manual", "License Info"};
    }

    @Override
    protected boolean onMenuItem(String item) {
        if ("User Manual".equals(item)) manual();
        else if ("License Info".equals(item)) licenseInfo();
        else return false;
        return true;
    }

    private View appIcon(int sizeDp) {
        FrameLayout f = new FrameLayout(ctx());
        f.setBackground(Ui.gradient(0xFF3B82F6, 0xFF1D4ED8, dp(sizeDp * 0.24f)));
        ImageView i = new ImageView(ctx());
        i.setImageResource(R.drawable.ic_graduation_cap);
        Ui.tint(i, Color.WHITE);
        f.addView(i, new FrameLayout.LayoutParams(dp(sizeDp * 0.58f), dp(sizeDp * 0.58f), Gravity.CENTER));
        f.setLayoutParams(new LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp)));
        return f;
    }

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("About", R.drawable.ic_info));
        LinearLayout b = scrollBody(root);
        LinearLayout texts = banner(b, bannerIcon(R.drawable.ic_graduation_cap), "Learning Explorer", T.t("Self-Learning Support Program"), R.drawable.ic_smartphone);
        TextView edition = Ui.text(ctx(), T.t("Android Edition"), 13, Color.WHITE, false);
        edition.setBackground(Ui.rounded(0x33FFFFFF, dp(12)));
        edition.setPadding(dp(10), dp(3), dp(10), dp(3));
        texts.addView(edition, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 0));

        LinearLayout info = card(b, null, 0);
        LinearLayout top = new LinearLayout(ctx());
        top.addView(appIcon(68));
        LinearLayout tt = new LinearLayout(ctx());
        tt.setOrientation(LinearLayout.VERTICAL);
        tt.setPadding(dp(14), 0, 0, 0);
        tt.addView(Ui.text(ctx(), "Learning Explorer", 20, col(R.color.textPrimary), true));
        tt.addView(Ui.text(ctx(), T.t("Self-Learning Support Program"), 14, col(R.color.textSecondary), false));
        TextView ver = Ui.text(ctx(), T.t("Version") + " " + BuildConfig.VERSION_NAME, 13, Color.WHITE, true);
        ver.setBackground(Ui.rounded(col(R.color.primary), dp(10)));
        ver.setPadding(dp(10), dp(3), dp(10), dp(3));
        tt.addView(ver, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 6));
        tt.addView(Ui.text(ctx(), T.t("A local and secure learning application for studying courses, taking assessments and viewing results."), 13, col(R.color.textPrimary), false));
        top.addView(tt, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        info.addView(top, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 8));
        fact(info, R.drawable.ic_layers, "Application", "Learning Explorer (Android)");
        fact(info, R.drawable.ic_layers, "Project", T.t("Self-Learning Support Program"));
        fact(info, R.drawable.ic_code_2, "Version", BuildConfig.VERSION_NAME + " (Build " + BuildConfig.VERSION_CODE + ")");
        fact(info, R.drawable.ic_database, "Database", "SQLite (" + T.t("Local") + ")");
        fact(info, R.drawable.ic_package, "Course Package", ".pau (" + T.t("Encrypted & Secured") + ")");
        fact(info, R.drawable.ic_unlink, "Operation", T.t("Local only (file exchange, no server)"));

        LinearLayout feat = card(b, null, 0);
        cardTitle(feat, "Main Features", R.drawable.ic_target, null, null);
        LinearLayout[] grid = grid(feat, FEATURES.length, 3);
        for (int i = 0; i < FEATURES.length; i++) {
            final Object[] f = FEATURES[i];
            LinearLayout c = new LinearLayout(ctx());
            c.setOrientation(LinearLayout.VERTICAL);
            c.setGravity(Gravity.CENTER);
            c.setBackground(Ui.rounded(col(R.color.tintBlue), dp(14)));
            c.setPadding(dp(4), dp(14), dp(4), dp(12));
            ImageView ic = new ImageView(ctx());
            ic.setImageResource((Integer) f[1]);
            Ui.tint(ic, col(R.color.primary));
            c.addView(ic, new LinearLayout.LayoutParams(dp(30), dp(30)));
            TextView l = Ui.text(ctx(), T.t((String) f[0]), 13, col(R.color.textPrimary), true);
            l.setGravity(Gravity.CENTER);
            l.setPadding(0, dp(6), 0, 0);
            c.addView(l);
            c.setOnClickListener(v -> main().show((String) f[2], null));
            cell(grid, i, 3, c);
        }
        for (LinearLayout row : grid)
            for (int i = 1; i < row.getChildCount(); i++) ((LinearLayout.LayoutParams) row.getChildAt(i).getLayoutParams()).leftMargin = dp(10);

        View manual = softButton(null, "User Manual", R.drawable.ic_book_open, v -> manual());
        View lic = softButton(null, "License Info", R.drawable.ic_info, v -> licenseInfo());
        View upd = softButton(null, "Check Local Update", R.drawable.ic_refresh_cw, v -> main().show("downloads", null));
        LinearLayout r1 = buttonRow(b, manual, lic);
        ((LinearLayout.LayoutParams) r1.getLayoutParams()).bottomMargin = 0;
        buttonRow(b, upd);

        LinearLayout sys = card(b, null, 0);
        cardTitle(sys, "System Info", R.drawable.ic_cpu, null, null);
        kv(sys, "Operating system", "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");
        kv(sys, "Device ID", store.displayDeviceId());
        kv(sys, "Face sign-in", FaceEngine.supported() ? T.t("Available") : T.t("Needs Android 5.0 or newer"));
        // Counting licenses verifies their signatures and the integrity check reads the whole database: off the main thread.
        final LinearLayout facts = new LinearLayout(ctx());
        facts.setOrientation(LinearLayout.VERTICAL);
        sys.addView(facts);
        asyncLoading(facts, () -> new String[] {String.valueOf(store.library.packages().size()), String.valueOf(store.licenses.list().size()), store.db.integrityCheck()}, v -> {
            kv(facts, "Courses", v[0]);
            kv(facts, "Licenses", v[1]);
            kv(facts, "Database check", v[2]);
        });

        TextView copy = Ui.text(ctx(), "© 2026 " + T.t("Self-Learning Support Program") + ". " + T.t("All Rights Reserved."), 13, col(R.color.textSecondary), false);
        copy.setGravity(Gravity.CENTER);
        b.addView(copy, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 6));
    }

    private void fact(LinearLayout card, int icon, String label, String value) {
        divider(card);
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, dp(10), 0, dp(10));
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, col(R.color.textPrimary));
        r.addView(i, Ui.lpMargins(ctx(), dp(22), dp(22), 0, 0, 14, 0));
        r.addView(Ui.text(ctx(), T.t(label), 15, col(R.color.textPrimary), true), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.8f));
        TextView v = Ui.text(ctx(), value, 14, col(R.color.textSecondary), false);
        v.setGravity(Gravity.END);
        r.addView(v, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f));
        card.addView(r);
    }

    private void manual() {
        String[] steps = {
            "My Courses › Import (.pau): import the course package from your teacher. Confirm the publisher fingerprint the first time.",
            "License (QR) › Activate License: show the purchase QR or save the request file, then scan the license QR code (older licenses also need the license number).",
            "Learning: read each section, run code examples, view media, answer practice questions and write notes. Mark sections as completed to raise your learning score.",
            "Assessments: start an assessment; the timer keeps running until you submit. Review your answers afterwards.",
            "Results & Reports: see your learning score, abilities and progress; export the result file for your teacher."
        };
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < steps.length; i++) sb.append(i + 1).append(".  ").append(T.t(steps[i])).append("\n\n");
        dialog("User Manual", sb.toString().trim());
    }

    private void licenseInfo() {
        StringBuilder sb = new StringBuilder(T.t("Learning Explorer itself is free to use for students of the Self-Learning Support Program. Every course needs its own course license, managed on the License (QR) page."));
        sb.append("\n\n").append(T.t("Third-Party")).append(":\n");
        for (String[] t : THIRD_PARTY) sb.append("• ").append(t[0]).append("  ").append(t[1]).append(" · ").append(t[2]).append("\n");
        dialog("License Info", sb.toString().trim());
    }

    private void dialog(String title, String text) {
        TextView t = Ui.text(ctx(), text, 14, col(R.color.textPrimary), false);
        t.setPadding(dp(22), dp(10), dp(22), 0);
        t.setTextIsSelectable(true);
        ScrollView sv = new ScrollView(ctx());
        sv.addView(t);
        new AlertDialog.Builder(ctx()).setTitle(T.t(title)).setView(sv).setPositiveButton(T.t("OK"), null).show();
    }
}
