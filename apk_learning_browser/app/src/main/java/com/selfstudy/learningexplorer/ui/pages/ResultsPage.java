package com.selfstudy.learningexplorer.ui.pages;

import android.annotation.TargetApi;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Paint;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.os.Build;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Exams;
import com.selfstudy.learningexplorer.data.Reports;
import com.selfstudy.learningexplorer.ui.RadarChart;
import com.selfstudy.learningexplorer.ui.ResultActivity;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.TrendChart;
import com.selfstudy.learningexplorer.ui.Ui;

import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * Results & Reports (mockup "results-reports"): overall result banner, tabs
 * Overview / Assessments / Course Reports / Learning History, assessment
 * tiles, score trend, ability radar, recent results, and the report exports
 * (text report, PDF, CSV and the result file for the teacher).
 */
public final class ResultsPage extends Page {
    private static final int REQ_EXPORT = 41;
    private static final int REQ_PDF = 42;
    private static final int REQ_CSV = 43;
    private static final String STATE_TAB = "tab";
    private String tab = "overview";
    private String pendingExport;
    private Data data;

    @Override
    public void onCreate(android.os.Bundle saved) {
        super.onCreate(saved);
        if (saved != null) tab = saved.getString(STATE_TAB, "overview");
    }

    @Override
    public void onSaveInstanceState(@androidx.annotation.NonNull android.os.Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(STATE_TAB, tab);
    }

    @Override
    protected String[] menuItems() {
        return new String[] {"Save result file", "Share result file", "Generate Report"};
    }

    @Override
    protected boolean onMenuItem(String item) {
        if ("Save result file".equals(item)) export(false);
        else if ("Share result file".equals(item)) export(true);
        else if ("Generate Report".equals(item)) generateReport();
        else return false;
        return true;
    }

    private static final class Data {
        Reports.Overview o;
        List<Reports.CourseSummary> courses;
        int total;
        int completed;
        int inProgress;
        int locked;
    }

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("Results & Reports", R.drawable.ic_bar_chart_3, action(R.drawable.ic_share_2, "Share result file", v -> export(true))));
        final LinearLayout b = scrollBody(root);
        asyncLoading(b, () -> {
            Data d = new Data();
            d.o = store.reports.overview();
            d.courses = store.reports.courses();
            for (Reports.CourseSummary c : d.courses) if (!"active".equals(c.license)) d.locked++;
            for (Exams.Summary s : store.exams.list(null)) {
                d.total++;
                if (s.inProgressAttemptId != null) d.inProgress++;
                else if (s.attempts > 0) d.completed++;
            }
            return d;
        }, d -> render(b, d));
    }

    private void render(LinearLayout b, Data d) {
        data = d;
        Reports.Overview o = d.o;
        // Banner: average result and how many attempts passed.
        FrameLayout trophy = new FrameLayout(ctx());
        ImageView ti = new ImageView(ctx());
        ti.setImageResource(R.drawable.ic_trophy);
        Ui.tint(ti, col(R.color.scoreYellow));
        trophy.addView(ti, new FrameLayout.LayoutParams(dp(50), dp(50), Gravity.CENTER));
        trophy.setLayoutParams(new LinearLayout.LayoutParams(dp(64), dp(64)));
        LinearLayout texts = banner(b, trophy, T.t("My Learning Results"), T.t("Overall Score"), R.drawable.ic_trending_up);
        texts.addView(Ui.text(ctx(), o.averagePercent == null ? "-" : Ui.num(o.averagePercent) + "%", 34, 0xFFFFFFFF, true));
        if (o.assessmentsTaken > 0) {
            int passed = (int) Math.round(o.passRate * o.assessmentsTaken / 100.0);
            boolean all = passed == o.assessmentsTaken;
            TextView chip = chip(T.t("{p} of {n} passed", "p", passed, "n", o.assessmentsTaken), all ? R.drawable.ic_check_circle_2 : R.drawable.ic_info,
                all ? R.color.green : R.color.amber, all ? R.color.tintGreen : R.color.tintAmber);
            texts.addView(chip, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 2, 0, 4));
        }
        texts.addView(Ui.text(ctx(), T.t("Learning score") + ": " + o.score + " / " + o.maxScore, 13, 0xFFDCE7FF, false));

        String[][] items = {{"overview", T.t("Overview")}, {"assessments", T.t("Assessments")}, {"courses", T.t("Course Reports")}, {"history", T.t("Learning History")}};
        b.addView(tabs(items, new int[] {R.drawable.ic_bar_chart_3, R.drawable.ic_clipboard_check, R.drawable.ic_book_open, R.drawable.ic_history}, tab, id -> {
            tab = id;
            rebuildFromTop();
        }));
        if ("assessments".equals(tab)) results(b, o.results, o.results.size(), false);
        else if ("courses".equals(tab)) courseReports(b, d.courses);
        else if ("history".equals(tab)) history(b, o);
        else overview(b, d);
    }

    private void overview(LinearLayout b, Data d) {
        Reports.Overview o = d.o;
        int cols = narrow() ? 2 : 4;
        LinearLayout[] grid = grid(b, 4, cols);
        cell(grid, 0, cols, tile(R.drawable.ic_layers, R.color.blue, R.color.tintBlue, String.valueOf(d.total), "Total Assessments"));
        cell(grid, 1, cols, tile(R.drawable.ic_check_circle_2, R.color.green, R.color.tintGreen, String.valueOf(d.completed), "Completed"));
        cell(grid, 2, cols, tile(R.drawable.ic_rotate_ccw, R.color.amber, R.color.tintAmber, String.valueOf(d.inProgress), "In Progress"));
        cell(grid, 3, cols, tile(R.drawable.ic_lock, R.color.purple, R.color.tintPurple, String.valueOf(d.locked), "Locked courses"));
        for (LinearLayout row : grid)
            for (int i = 1; i < row.getChildCount(); i++) ((LinearLayout.LayoutParams) row.getChildAt(i).getLayoutParams()).leftMargin = dp(8);

        boolean wide = getResources().getConfiguration().screenWidthDp >= 600;
        LinearLayout charts = new LinearLayout(ctx());
        charts.setOrientation(wide ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        b.addView(charts, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 0));
        LinearLayout trend = detachedCard();
        cardTitle(trend, "Score Trend", R.drawable.ic_trending_up, null, null);
        TrendChart chart = new TrendChart(ctx());
        List<Double> pct = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        List<Exams.Result> oldestFirst = new ArrayList<>(o.results);
        Collections.reverse(oldestFirst);
        int from = Math.max(0, oldestFirst.size() - 8);
        for (int i = from; i < oldestFirst.size(); i++) {
            pct.add(oldestFirst.get(i).percent);
            labels.add("#" + (i + 1));
        }
        chart.setPercentValues(pct, labels);
        if (pct.isEmpty()) trend.addView(Ui.text(ctx(), T.t("Take an assessment to see your results here."), 14, col(R.color.textSecondary), false));
        else trend.addView(chart);
        LinearLayout ability = detachedCard();
        cardTitle(ability, "Ability Evaluation", R.drawable.ic_target, null, null);
        RadarChart radar = new RadarChart(ctx());
        radar.setValues(o.abilities);
        if (o.abilities.isEmpty()) ability.addView(Ui.text(ctx(), T.t("Take an assessment to see your results here."), 14, col(R.color.textSecondary), false));
        else ability.addView(radar);
        if (o.strongest != null) ability.addView(Ui.text(ctx(), T.t("Your strongest area is {x}.", "x", T.t(o.strongest)), 13, col(R.color.green), false));
        if (wide) {
            charts.addView(trend, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1);
            lp.leftMargin = dp(12);
            charts.addView(ability, lp);
        } else {
            charts.addView(trend, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
            charts.addView(ability, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        }
        if (wide) ((LinearLayout.LayoutParams) charts.getLayoutParams()).bottomMargin = dp(14);

        results(b, o.results, 3, true);

        View report = softButton(null, "Generate Report", R.drawable.ic_file_text, v -> generateReport());
        View pdf = softButton(null, "Export (PDF)", R.drawable.ic_file_down, v -> pickExport(REQ_PDF, "application/pdf", ".pdf"));
        View csv = softButton(null, "Export (CSV)", R.drawable.ic_file_spreadsheet, v -> exportCsv());
        if (!narrow() && Build.VERSION.SDK_INT >= 19) buttonRow(b, report, pdf, csv);
        else if (Build.VERSION.SDK_INT >= 19) {
            buttonRow(b, report);
            buttonRow(b, pdf, csv);
        } else buttonRow(b, report, csv);
    }

    private LinearLayout detachedCard() {
        LinearLayout c = new LinearLayout(ctx());
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackgroundResource(R.drawable.bg_card);
        c.setPadding(dp(14), dp(14), dp(14), dp(12));
        return c;
    }

    private void results(LinearLayout b, final List<Exams.Result> list, int max, boolean viewAll) {
        LinearLayout rr = card(b, null, 0);
        cardTitle(rr, viewAll ? "Recent Results" : "All Results", R.drawable.ic_clipboard_check, viewAll && list.size() > max ? "View All" : null, v -> {
            tab = "assessments";
            rebuildFromTop();
        });
        if (list.isEmpty()) rr.addView(Ui.text(ctx(), T.t("No results yet"), 14, col(R.color.textSecondary), false));
        for (int i = 0; i < list.size() && i < max; i++) {
            final Exams.Result r = list.get(i);
            if (i > 0) divider(rr);
            LinearLayout row = new LinearLayout(ctx());
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(10), 0, dp(10));
            FrameLayout ic = new FrameLayout(ctx());
            ic.setBackground(Ui.rounded(col(R.color.tintBlue), dp(10)));
            ImageView iv = new ImageView(ctx());
            iv.setImageResource(R.drawable.ic_clipboard_check);
            Ui.tint(iv, col(R.color.primary));
            ic.addView(iv, new FrameLayout.LayoutParams(dp(24), dp(24), Gravity.CENTER));
            row.addView(ic, new LinearLayout.LayoutParams(dp(42), dp(42)));
            LinearLayout t = new LinearLayout(ctx());
            t.setOrientation(LinearLayout.VERTICAL);
            t.setPadding(dp(12), 0, dp(6), 0);
            TextView title = Ui.text(ctx(), r.assessmentTitle, 15, col(R.color.textPrimary), true);
            title.setMaxLines(2);
            title.setEllipsize(TextUtils.TruncateAt.END);
            t.addView(title);
            t.addView(Ui.text(ctx(), T.t("{n} Questions", "n", r.questionCount) + "  |  " + Ui.relative(r.submittedAt), 12, col(R.color.textSecondary), false));
            row.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            int color = r.percent >= 85 ? R.color.green : r.passed ? R.color.amber : R.color.red;
            LinearLayout score = new LinearLayout(ctx());
            score.setOrientation(LinearLayout.VERTICAL);
            score.setGravity(Gravity.END);
            score.addView(Ui.text(ctx(), Ui.num(r.percent) + "%", 17, col(color), true));
            score.addView(r.passed ? chip(T.t("Passed"), 0, R.color.green, R.color.tintGreen) : chip(T.t("Failed"), 0, R.color.red, R.color.tintRed));
            row.addView(score);
            ImageView ch = new ImageView(ctx());
            ch.setImageResource(R.drawable.ic_chevron_right);
            Ui.tint(ch, col(R.color.primary));
            row.addView(ch, Ui.lpMargins(ctx(), dp(22), dp(22), 6, 0, 0, 0));
            row.setOnClickListener(v -> startActivity(new Intent(ctx(), ResultActivity.class).putExtra(ResultActivity.EXTRA_ATTEMPT, r.attemptId)));
            row.setBackgroundResource(android.R.drawable.list_selector_background);
            rr.addView(row);
        }
    }

    private void courseReports(LinearLayout b, List<Reports.CourseSummary> courses) {
        if (courses.isEmpty()) {
            empty(b, R.drawable.ic_book_open, "No courses imported", null);
            return;
        }
        for (final Reports.CourseSummary c : courses) {
            LinearLayout card = card(b, null, 0);
            LinearLayout top = new LinearLayout(ctx());
            top.setGravity(Gravity.CENTER_VERTICAL);
            top.addView(Ui.courseBadge(ctx(), c.title, 52));
            LinearLayout t = new LinearLayout(ctx());
            t.setOrientation(LinearLayout.VERTICAL);
            t.setPadding(dp(12), 0, 0, 0);
            t.addView(Ui.text(ctx(), c.title, 16, col(R.color.textPrimary), true));
            t.addView(Ui.text(ctx(), "v" + c.versionLabel + "  ·  " + T.t(c.licenseReason), 12, col(R.color.textSecondary), false));
            top.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            card.addView(top);
            LinearLayout pr = new LinearLayout(ctx());
            pr.setGravity(Gravity.CENTER_VERTICAL);
            pr.setPadding(0, dp(10), 0, dp(6));
            pr.addView(progress(null, c.progressPercent), new LinearLayout.LayoutParams(0, dp(10), 1));
            pr.addView(Ui.text(ctx(), "  " + c.progressPercent + "%", 14, col(R.color.textPrimary), true));
            card.addView(pr);
            kv(card, "Chapters", c.chaptersCompleted + " / " + c.chapters);
            kv(card, "Sections", c.sectionsCompleted + " / " + c.sections);
            kv(card, "Assessments", String.valueOf(c.assessmentsTaken));
            kv(card, "Average score", c.averagePercent == null ? "-" : Ui.num(c.averagePercent) + "%");
        }
    }

    private void history(LinearLayout b, Reports.Overview o) {
        LinearLayout trend = card(b, null, 0);
        cardTitle(trend, "Learning score", R.drawable.ic_star, null, null);
        TrendChart chart = new TrendChart(ctx());
        chart.setValues(o.trend);
        trend.addView(chart);
        LinearLayout hist = card(b, null, 0);
        cardTitle(hist, "Learning score history", R.drawable.ic_history, null, null);
        for (int i = 0; i < o.scoreEvents.size() && i < 50; i++) {
            ContentValues e = o.scoreEvents.get(i);
            if (i > 0) divider(hist);
            int d = e.getAsInteger("delta");
            LinearLayout r = new LinearLayout(ctx());
            r.setGravity(Gravity.CENTER_VERTICAL);
            r.setPadding(0, dp(8), 0, dp(8));
            LinearLayout t = new LinearLayout(ctx());
            t.setOrientation(LinearLayout.VERTICAL);
            t.addView(Ui.text(ctx(), activityTitle(e.getAsString("description")), 14, col(R.color.textPrimary), false));
            t.addView(Ui.text(ctx(), Ui.relative(e.getAsString("at")), 12, col(R.color.textSecondary), false));
            r.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            r.addView(Ui.text(ctx(), "initial".equals(e.getAsString("kind")) ? String.valueOf(d) : (d > 0 ? "+" : "") + d, 15, col(d >= 0 ? R.color.green : R.color.red), true));
            hist.addView(r);
        }
    }

    /* ---------------- reports and exports ---------------- */

    /** The report as plain text lines (shown, shared, and written to PDF). */
    private List<String> reportLines() {
        List<String> l = new ArrayList<>();
        Reports.Overview o = data.o;
        l.add(T.t("Learning Report") + " — " + store.student().displayName + " (" + store.student().username + ")");
        l.add(T.t("Device ID") + ": " + store.deviceId + "   " + Ui.dateTime(LicenseToken.isoNow()));
        l.add("");
        l.add(T.t("Learning score") + ": " + o.score + " / " + o.maxScore);
        l.add(T.t("Assessments") + ": " + o.assessmentsTaken + "   " + T.t("Pass Rate") + ": " + (o.passRate == null ? "-" : Ui.num(o.passRate) + "%")
            + "   " + T.t("Average score") + ": " + (o.averagePercent == null ? "-" : Ui.num(o.averagePercent) + "%"));
        if (!o.abilities.isEmpty()) {
            l.add("");
            l.add(T.t("Ability Evaluation"));
            for (Map.Entry<String, Double> e : o.abilities.entrySet()) l.add("  " + T.t(e.getKey()) + ": " + Ui.num(e.getValue()) + "%");
        }
        l.add("");
        l.add(T.t("Course Reports"));
        for (Reports.CourseSummary c : data.courses)
            l.add("  " + c.title + " (v" + c.versionLabel + "): " + c.progressPercent + "%, " + T.t("Sections") + " " + c.sectionsCompleted + "/" + c.sections
                + ", " + T.t("Assessments") + " " + c.assessmentsTaken);
        l.add("");
        l.add(T.t("All Results"));
        for (Exams.Result r : data.o.results)
            l.add("  " + Ui.dateTime(r.submittedAt) + "  " + r.assessmentTitle + " (" + r.courseTitle + "): " + Ui.num(r.score) + "/" + Ui.num(r.totalScore) + " = "
                + Ui.num(r.percent) + "%  " + T.t(r.passed ? "Passed" : "Failed"));
        return l;
    }

    private void generateReport() {
        if (data == null) return;
        final String text = TextUtils.join("\n", reportLines());
        TextView t = Ui.text(ctx(), text, 13, col(R.color.textPrimary), false);
        t.setTextIsSelectable(true);
        t.setPadding(dp(20), dp(10), dp(20), 0);
        android.widget.ScrollView sv = new android.widget.ScrollView(ctx());
        sv.addView(t);
        new androidx.appcompat.app.AlertDialog.Builder(ctx()).setTitle(T.t("Learning Report")).setView(sv).setNegativeButton(T.t("Close"), null)
            .setPositiveButton(T.t("Share..."), (x, y) -> startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                .putExtra(Intent.EXTRA_SUBJECT, T.t("Learning Report")), T.t("Share...")))).show();
    }

    private String csv() {
        StringBuilder b = new StringBuilder().append((char) 0xFEFF);
        b.append("date,course,assessment,score,total,percent,passed,duration_seconds\r\n");
        for (Exams.Result r : data.o.results)
            b.append(csvCell(r.submittedAt)).append(',').append(csvCell(r.courseTitle)).append(',').append(csvCell(r.assessmentTitle)).append(',').append(Ui.num(r.score))
                .append(',').append(Ui.num(r.totalScore)).append(',').append(Ui.num(r.percent)).append(',').append(r.passed).append(',').append(r.durationSeconds).append("\r\n");
        return b.toString();
    }

    private static String csvCell(String s) {
        String v = s == null ? "" : s;
        return v.matches(".*[\",\\r\\n].*") ? "\"" + v.replace("\"", "\"\"") + "\"" : v;
    }

    private void exportCsv() {
        if (data == null) return;
        if (Build.VERSION.SDK_INT < 19) {
            startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/csv").putExtra(Intent.EXTRA_TEXT, csv()), T.t("Export (CSV)")));
            return;
        }
        pickExport(REQ_CSV, "text/csv", ".csv");
    }

    private String fileBase() {
        return "learning-report-" + store.student().username + "-" + LicenseToken.isoNow().substring(0, 10);
    }

    private void pickExport(int request, String mime, String ext) {
        if (data == null || Build.VERSION.SDK_INT < 19) return;
        try {
            startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime).putExtra(Intent.EXTRA_TITLE, fileBase() + ext), request);
        } catch (Exception e) {
            Ui.info(ctx(), "Synchronization", T.t("No file picker is available on this device."));
        }
    }

    /** A simple A4 PDF of the report lines (Android 4.4+). */
    @TargetApi(19)
    private void writePdf(OutputStream out, List<String> lines) throws java.io.IOException {
        PdfDocument pdf = new PdfDocument();
        Paint title = new Paint(Paint.ANTI_ALIAS_FLAG);
        title.setTextSize(16);
        title.setFakeBoldText(true);
        Paint body = new Paint(Paint.ANTI_ALIAS_FLAG);
        body.setTextSize(10);
        int pageNo = 0;
        int y = 0;
        PdfDocument.Page page = null;
        for (int i = 0; i < lines.size(); i++) {
            if (page == null || y > 800) {
                if (page != null) pdf.finishPage(page);
                page = pdf.startPage(new PdfDocument.PageInfo.Builder(595, 842, ++pageNo).create());
                y = 50;
            }
            String line = lines.get(i);
            Paint p = i == 0 ? title : body;
            // Long lines are wrapped at the page width.
            while (p.measureText(line) > 515 && line.length() > 10) {
                int cut = p.breakText(line, true, 515, null);
                page.getCanvas().drawText(line.substring(0, cut), 40, y, p);
                line = "    " + line.substring(cut);
                y += 14;
            }
            page.getCanvas().drawText(line, 40, y, p);
            y += i == 0 ? 24 : 14;
        }
        if (page != null) pdf.finishPage(page);
        try {
            pdf.writeTo(out);
        } finally {
            pdf.close();
        }
    }

    private void export(final boolean share) {
        async(() -> store.exams.exportResults().toString(2), json -> {
            if (share || Build.VERSION.SDK_INT < 19) {
                Intent i = new Intent(Intent.ACTION_SEND).setType("application/json").putExtra(Intent.EXTRA_TEXT, json)
                    .putExtra(Intent.EXTRA_SUBJECT, "slsp-results " + store.student().username);
                startActivity(Intent.createChooser(i, T.t("Export for teacher")));
                return;
            }
            pendingExport = json;
            String name = "results-" + store.student().username + "-" + LicenseToken.isoNow().substring(0, 10) + ".json";
            startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE, name), REQ_EXPORT);
        });
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_EXPORT && requestCode != REQ_PDF && requestCode != REQ_CSV) return;
        final String json = pendingExport;
        pendingExport = null;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return;
        if (requestCode == REQ_EXPORT && json == null) return;
        if (requestCode != REQ_EXPORT && this.data == null) return;
        final Uri uri = data.getData();
        final List<String> lines = requestCode == REQ_PDF ? reportLines() : null;
        final String csv = requestCode == REQ_CSV ? csv() : null;
        async(() -> {
            try (OutputStream out = ctx().getApplicationContext().getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new UserException("The file could not be saved.");
                if (requestCode == REQ_PDF && Build.VERSION.SDK_INT >= 19) writePdf(out, lines);
                else out.write((requestCode == REQ_CSV ? csv : json).getBytes("UTF-8"));
            }
            return true;
        }, ok -> Ui.toast(ctx(), T.t("Saved.")));
    }
}
