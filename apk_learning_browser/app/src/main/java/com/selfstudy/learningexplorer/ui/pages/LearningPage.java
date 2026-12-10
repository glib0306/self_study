package com.selfstudy.learningexplorer.ui.pages;

import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.data.Learning;
import com.selfstudy.learningexplorer.data.Reports;
import com.selfstudy.learningexplorer.ui.ReaderActivity;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Chapter and section navigation of an authorised course (SRS 6.4, 7.2). */
public final class LearningPage extends Page {
    public static final String ARG_COURSE = "courseId";
    private String courseId;

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (getArguments() != null) courseId = getArguments().getString(ARG_COURSE);
        if (saved != null) courseId = saved.getString(ARG_COURSE, courseId);
    }

    @Override
    public void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(ARG_COURSE, courseId);
    }

    private static final class Outline {
        List<Reports.CourseSummary> courses = new ArrayList<>();
        Reports.CourseSummary course;
        JSONObject doc;
        Map<String, String> statuses;
        String error;
    }

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("Learning", R.drawable.ic_monitor_play, action(R.drawable.ic_clipboard_check, "Assessments", v -> main().show("assessments", null))));
        final LinearLayout b = scrollBody(root);
        if (scoreLock(b)) return;
        // The course is decrypted the first time it is opened: a spinner until the outline is there.
        asyncLoading(b, () -> {
            Outline o = new Outline();
            for (Reports.CourseSummary c : store.reports.courses()) if ("active".equals(c.license)) o.courses.add(c);
            if (o.courses.isEmpty()) return o;
            if (courseId == null) {
                Reports.Dashboard d = store.reports.dashboard();
                courseId = d.continueCourse != null && "active".equals(d.continueCourse.license) ? d.continueCourse.courseId : o.courses.get(0).courseId;
            }
            for (Reports.CourseSummary c : o.courses) if (c.courseId.equals(courseId)) o.course = c;
            if (o.course == null) o.course = o.courses.get(0);
            courseId = o.course.courseId;
            try {
                o.doc = store.library.load(courseId);
                o.statuses = store.learning.statuses(courseId);
            } catch (Exception e) {
                o.error = Ui.message(e);
            }
            return o;
        }, o -> render(b, o));
    }

    private void render(LinearLayout b, Outline o) {
        if (o.courses.isEmpty()) {
            empty(b, R.drawable.ic_lock, "No authorized course", "Import a course and activate its license first.");
            button(b, "Go to My Courses", R.drawable.ic_book_open, true, v -> main().show("courses", null));
            return;
        }
        final Reports.CourseSummary c = o.course;
        String where = c.lastSectionTitle != null ? T.t("Continue") + ": " + c.lastChapterTitle + " · " + c.lastSectionTitle
            : T.t("{c} chapters · {s} sections", "c", c.chapters, "s", c.sections) + " · v" + c.versionLabel;
        LinearLayout texts = banner(b, Ui.courseBadge(ctx(), c.title, 64), c.title, where, R.drawable.ic_monitor_play);
        LinearLayout pr = new LinearLayout(ctx());
        pr.setGravity(Gravity.CENTER_VERTICAL);
        pr.setPadding(0, dp(8), 0, 0);
        android.widget.ProgressBar bar = progress(null, c.progressPercent);
        bar.setProgressDrawable(getResources().getDrawable(R.drawable.progress_white));
        pr.addView(bar, new LinearLayout.LayoutParams(0, dp(8), 1));
        pr.addView(Ui.text(ctx(), "  " + c.progressPercent + "%", 15, 0xFFFFFFFF, true));
        texts.addView(pr);
        if (o.courses.size() > 1) ((View) texts.getParent()).setOnClickListener(v -> chooseCourse(o));
        View cont = button(null, c.lastSectionId != null ? "Continue Learning" : "Start learning", R.drawable.ic_play, true, v -> {
            if (c.lastSectionId != null) openSection(c.lastSectionId);
            else if (o.doc != null && !Learning.flatSections(o.doc).isEmpty()) openSection(Learning.flatSections(o.doc).get(0).section.optString("id"));
        });
        if (o.courses.size() > 1) buttonRow(b, cont, softButton(null, "Change course", R.drawable.ic_book_open, v -> chooseCourse(o)));
        else buttonRow(b, cont);
        if (o.error != null) {
            TextView e = Ui.text(ctx(), o.error, 15, col(R.color.red), false);
            b.addView(e);
            return;
        }
        JSONArray chapters = Learning.sorted(o.doc.optJSONArray("chapters"));
        if (chapters.length() == 0) empty(b, R.drawable.ic_file_text, "This course has no sections.", null);
        for (int i = 0; i < chapters.length(); i++) {
            JSONObject ch = chapters.optJSONObject(i);
            String ct = ch.optString("title");
            LinearLayout card = card(b, ct.toLowerCase(java.util.Locale.ROOT).startsWith("chapter") ? ct : T.t("Chapter {n}", "n", i + 1) + ": " + ct, 0);
            JSONArray sections = Learning.sorted(ch.optJSONArray("sections"));
            for (int k = 0; k < sections.length(); k++) {
                final JSONObject s = sections.optJSONObject(k);
                String st = o.statuses.get(s.optString("id"));
                int icon = Learning.COMPLETED.equals(st) ? R.drawable.ic_check_circle_2 : Learning.IN_PROGRESS.equals(st) ? R.drawable.ic_play_circle : R.drawable.ic_circle;
                int colr = Learning.COMPLETED.equals(st) ? R.color.green : Learning.IN_PROGRESS.equals(st) ? R.color.blue : R.color.textSecondary;
                JSONArray qs = s.optJSONArray("questions");
                int nq = qs == null ? 0 : qs.length();
                String sub = (Learning.COMPLETED.equals(st) ? T.t("Completed") : Learning.IN_PROGRESS.equals(st) ? T.t("In Progress") : T.t("Not Started"))
                    + (nq > 0 ? "  ·  " + T.t("{n} questions", "n", nq) : "");
                LinearLayout r = row(card, 0, 0, 0, s.optString("title"), sub, null, v -> openSection(s.optString("id")));
                ImageView si = new ImageView(ctx());
                si.setImageResource(icon);
                Ui.tint(si, col(colr));
                r.addView(si, 0, Ui.lpMargins(ctx(), dp(22), dp(22), 0, 0, 12, 0));
                if (s.optString("id").equals(c.lastSectionId)) r.setBackground(Ui.rounded(col(R.color.tintBlue), dp(10)));
                if (k < sections.length() - 1) divider(card);
            }
        }
    }

    private void chooseCourse(Outline o) {
        String[] names = new String[o.courses.size()];
        int sel = 0;
        for (int i = 0; i < names.length; i++) {
            names[i] = o.courses.get(i).title;
            if (o.courses.get(i).courseId.equals(courseId)) sel = i;
        }
        new androidx.appcompat.app.AlertDialog.Builder(ctx()).setTitle(T.t("Change course")).setSingleChoiceItems(names, sel, (d, w) -> {
            d.dismiss();
            courseId = o.courses.get(w).courseId;
            rebuildFromTop();
        }).show();
    }

    private void openSection(String sectionId) {
        startActivity(new Intent(ctx(), ReaderActivity.class).putExtra(ReaderActivity.EXTRA_COURSE, courseId).putExtra(ReaderActivity.EXTRA_SECTION, sectionId));
    }
}
