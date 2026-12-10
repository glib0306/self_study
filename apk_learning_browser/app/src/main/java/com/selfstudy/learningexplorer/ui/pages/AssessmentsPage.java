package com.selfstudy.learningexplorer.ui.pages;

import android.content.Intent;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.data.Exams;
import com.selfstudy.learningexplorer.data.Reports;
import com.selfstudy.learningexplorer.ui.ExamActivity;
import com.selfstudy.learningexplorer.ui.ResultActivity;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Assessments (mockup "assessments"): the course banner (tap to change the
 * course), tabs All / Quizzes / Exams / My Results, one row per assessment
 * with its status and action, the summary and the latest result.
 */
public final class AssessmentsPage extends Page {
    private static final String STATE_TAB = "tab";
    private static final String STATE_COURSE = "course";
    private static final int[][] ROW_STYLE = {
        {R.drawable.ic_list_checks, R.color.green, R.color.tintGreen},
        {R.drawable.ic_clipboard_check, R.color.blue, R.color.tintBlue},
        {R.drawable.ic_layers, R.color.purple, R.color.tintPurple},
        {R.drawable.ic_code_2, R.color.amber, R.color.tintAmber},
        {R.drawable.ic_target, R.color.red, R.color.tintRed}
    };
    private String tab = "all";
    private String courseId;

    @Override
    public void onCreate(android.os.Bundle saved) {
        super.onCreate(saved);
        if (saved != null) {
            tab = saved.getString(STATE_TAB, "all");
            courseId = saved.getString(STATE_COURSE);
        }
    }

    @Override
    public void onSaveInstanceState(@androidx.annotation.NonNull android.os.Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(STATE_TAB, tab);
        out.putString(STATE_COURSE, courseId);
    }

    @Override
    protected String[] menuItems() {
        return new String[] {"Change course", "Results & Reports"};
    }

    @Override
    protected boolean onMenuItem(String item) {
        if ("Change course".equals(item)) chooseCourse();
        else if ("Results & Reports".equals(item)) main().show("results", null);
        else return false;
        return true;
    }

    private static final class Data {
        List<Reports.CourseSummary> courses = new ArrayList<>();
        Reports.CourseSummary course;
        List<Exams.Summary> list = new ArrayList<>();
        List<Exams.Result> history = new ArrayList<>();
        int locked;
    }

    private Data data;

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("Assessments", R.drawable.ic_clipboard_check, action(R.drawable.ic_bar_chart_3, "Results & Reports", v -> main().show("results", null))));
        final LinearLayout b = scrollBody(root);
        if (scoreLock(b)) return;
        // Listing assessments decrypts the licensed courses: a spinner until it is done.
        asyncLoading(b, () -> {
            Data d = new Data();
            for (Reports.CourseSummary c : store.reports.courses()) {
                if ("active".equals(c.license)) d.courses.add(c);
                else d.locked++;
            }
            for (Reports.CourseSummary c : d.courses) if (c.courseId.equals(courseId)) d.course = c;
            if (d.course == null && !d.courses.isEmpty()) d.course = d.courses.get(0);
            if (d.course != null) {
                d.list = store.exams.list(d.course.courseId);
                for (Exams.Result r : store.exams.history()) if (r.courseId.equals(d.course.courseId)) d.history.add(r);
            }
            return d;
        }, d -> render(b, d));
    }

    private static boolean isQuiz(JSONObject a) {
        String t = a.optString("type", "quiz");
        return "quiz".equals(t) || "unit_test".equals(t);
    }

    private void render(LinearLayout b, Data d) {
        data = d;
        if (d.course == null) {
            empty(b, R.drawable.ic_clipboard_check, "No assessments available", "Assessments appear here for courses you are licensed for.");
            button(b, "Go to My Courses", R.drawable.ic_book_open, true, v -> main().show("courses", null));
            return;
        }
        courseId = d.course.courseId;
        LinearLayout texts = banner(b, Ui.courseBadge(ctx(), d.course.title, 64), d.course.title,
            T.t("Assessments & Exams") + (d.courses.size() > 1 ? "  ·  " + T.t("Tap to change course") : ""), R.drawable.ic_list_checks);
        if (d.courses.size() > 1) ((View) texts.getParent()).setOnClickListener(v -> chooseCourse());

        int quizzes = 0;
        for (Exams.Summary s : d.list) if (isQuiz(s.assessment)) quizzes++;
        String[][] items = {{"all", T.t("Assessments")}, {"quiz", T.t("Quizzes") + " (" + quizzes + ")"}, {"exam", T.t("Exams") + " (" + (d.list.size() - quizzes) + ")"},
            {"results", T.t("My Results")}};
        b.addView(tabs(items, new int[] {R.drawable.ic_clipboard_check, R.drawable.ic_target, R.drawable.ic_graduation_cap, R.drawable.ic_trophy}, tab, id -> {
            tab = id;
            rebuildFromTop();
        }));
        if ("results".equals(tab)) {
            renderResults(b, d.history);
            return;
        }
        LinearLayout list = card(b, null, 0);
        list.setPadding(dp(12), dp(4), dp(12), dp(4));
        int shown = 0;
        for (int i = 0; i < d.list.size(); i++) {
            Exams.Summary s = d.list.get(i);
            boolean quiz = isQuiz(s.assessment);
            if ("quiz".equals(tab) && !quiz || "exam".equals(tab) && quiz) continue;
            if (shown > 0) divider(list);
            assessmentRow(list, s, i, d.history);
            shown++;
        }
        if (shown == 0) empty(list, R.drawable.ic_clipboard_check, "No assessments available", null);

        LinearLayout pair = new LinearLayout(ctx());
        pair.setOrientation(narrow() ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        b.addView(pair, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        summary(pair, d);
        latest(pair, d.history);
    }

    private void assessmentRow(LinearLayout parent, final Exams.Summary s, int index, List<Exams.Result> history) {
        JSONObject a = s.assessment;
        int[] style = ROW_STYLE[index % ROW_STYLE.length];
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, dp(12), 0, dp(12));
        FrameLayout icon = new FrameLayout(ctx());
        icon.setBackground(Ui.rounded(col(style[2]), dp(12)));
        ImageView ic = new ImageView(ctx());
        ic.setImageResource(style[0]);
        Ui.tint(ic, col(style[1]));
        icon.addView(ic, new FrameLayout.LayoutParams(dp(28), dp(28), Gravity.CENTER));
        r.addView(icon, new LinearLayout.LayoutParams(dp(50), dp(50)));
        LinearLayout t = new LinearLayout(ctx());
        t.setOrientation(LinearLayout.VERTICAL);
        t.setPadding(dp(12), 0, dp(6), 0);
        TextView title = Ui.text(ctx(), a.optString("title"), 16, col(R.color.textPrimary), true);
        title.setMaxLines(2);
        title.setEllipsize(TextUtils.TruncateAt.END);
        t.addView(title);
        int minutes = a.optInt("durationMinutes");
        t.addView(Ui.text(ctx(), T.t("{n} Questions", "n", s.questionCount) + "  ·  " + (minutes > 0 ? T.t("{n} min", "n", minutes) : T.t("No time limit"))
            + (s.attempts > 0 && s.bestPercent != null ? "  ·  " + T.t("Score") + " " + Ui.num(s.bestPercent) + "%" : ""), 13, col(R.color.textSecondary), false));
        LinearLayout st = new LinearLayout(ctx());
        st.setGravity(Gravity.CENTER_VERTICAL);
        st.setPadding(0, dp(6), 0, 0);
        if (s.inProgressAttemptId != null) st.addView(chip(T.t("In Progress"), R.drawable.ic_rotate_ccw, R.color.blue, R.color.tintBlue));
        else if (s.attempts > 0) {
            st.addView(chip(T.t("Completed"), R.drawable.ic_check_circle_2, R.color.green, R.color.tintGreen));
        } else st.addView(chip(T.t("Not Started"), R.drawable.ic_play, R.color.blue, R.color.tintBlue));
        t.addView(st);
        r.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        final Exams.Result last = lastResult(history, a.optString("id"));
        View go;
        if (s.inProgressAttemptId != null) go = button(null, "Continue", R.drawable.ic_play, true, v -> start(s));
        else if (s.attempts > 0 && last != null)
            go = button(null, "Review", R.drawable.ic_file_text, true, v -> startActivity(new Intent(ctx(), ResultActivity.class).putExtra(ResultActivity.EXTRA_ATTEMPT, last.attemptId)));
        else go = button(null, "Start", R.drawable.ic_play, true, v -> start(s));
        r.addView(go, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(46)));
        // Tapping the row starts (or retakes) the assessment.
        r.setOnClickListener(v -> start(s));
        r.setBackgroundResource(android.R.drawable.list_selector_background);
        parent.addView(r);
    }

    private static Exams.Result lastResult(List<Exams.Result> history, String assessmentId) {
        for (Exams.Result r : history) if (r.assessmentId.equals(assessmentId)) return r;
        return null;
    }

    private void summary(LinearLayout pair, Data d) {
        int completed = 0;
        int inProgress = 0;
        int notStarted = 0;
        for (Exams.Summary s : d.list) {
            if (s.inProgressAttemptId != null) inProgress++;
            else if (s.attempts > 0) completed++;
            else notStarted++;
        }
        LinearLayout c = card(new LinearLayout(ctx()), null, 0);
        ((ViewGroup) c.getParent()).removeView(c);
        c.setPadding(dp(14), dp(12), dp(14), dp(8));
        cardTitle(c, "Assessment Summary", R.drawable.ic_bar_chart_3, null, null);
        Map<String, Object[]> rows = new LinkedHashMap<>();
        rows.put("Total Assessments", new Object[] {R.drawable.ic_clipboard_check, R.color.textSecondary, d.list.size()});
        rows.put("Completed", new Object[] {R.drawable.ic_check_circle_2, R.color.green, completed});
        rows.put("In Progress", new Object[] {R.drawable.ic_rotate_ccw, R.color.blue, inProgress});
        rows.put("Not Started", new Object[] {R.drawable.ic_play, R.color.blue, notStarted});
        rows.put("Locked courses", new Object[] {R.drawable.ic_lock, R.color.textSecondary, d.locked});
        boolean first = true;
        for (Map.Entry<String, Object[]> e : rows.entrySet()) {
            if (!first) divider(c);
            first = false;
            LinearLayout r = new LinearLayout(ctx());
            r.setGravity(Gravity.CENTER_VERTICAL);
            r.setPadding(0, dp(7), 0, dp(7));
            ImageView i = new ImageView(ctx());
            i.setImageResource((Integer) e.getValue()[0]);
            Ui.tint(i, col((Integer) e.getValue()[1]));
            r.addView(i, Ui.lpMargins(ctx(), dp(18), dp(18), 0, 0, 10, 0));
            r.addView(Ui.text(ctx(), T.t(e.getKey()), 14, col(R.color.textPrimary), false), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            r.addView(Ui.text(ctx(), String.valueOf(e.getValue()[2]), 15, col(R.color.textPrimary), true));
            c.addView(r);
        }
        if (narrow()) pair.addView(c, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        else pair.addView(c, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1));
    }

    private void latest(LinearLayout pair, List<Exams.Result> history) {
        LinearLayout c = card(new LinearLayout(ctx()), null, 0);
        ((ViewGroup) c.getParent()).removeView(c);
        c.setPadding(dp(14), dp(12), dp(14), dp(8));
        cardTitle(c, "Latest Result", R.drawable.ic_trophy, null, null);
        if (history.isEmpty()) c.addView(Ui.text(ctx(), T.t("No results yet"), 14, col(R.color.textSecondary), false));
        else {
            final Exams.Result r = history.get(0);
            TextView t = Ui.text(ctx(), r.assessmentTitle, 15, col(R.color.textPrimary), true);
            t.setMaxLines(2);
            t.setEllipsize(TextUtils.TruncateAt.END);
            c.addView(t);
            latestRow(c, "Score", Ui.text(ctx(), Ui.num(r.percent) + "%", 17, col(r.passed ? R.color.green : R.color.red), true));
            latestRow(c, "Result", r.passed ? chip(T.t("Passed"), 0, R.color.green, R.color.tintGreen) : chip(T.t("Failed"), 0, R.color.red, R.color.tintRed));
            latestRow(c, "Date", Ui.text(ctx(), Ui.dateTime(r.submittedAt), 13, col(R.color.textPrimary), false));
            c.setOnClickListener(v -> startActivity(new Intent(ctx(), ResultActivity.class).putExtra(ResultActivity.EXTRA_ATTEMPT, r.attemptId)));
        }
        if (narrow()) pair.addView(c, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 0));
        else {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1);
            lp.leftMargin = dp(10);
            pair.addView(c, lp);
        }
    }

    private void latestRow(LinearLayout c, String label, View value) {
        divider(c);
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, dp(8), 0, dp(8));
        r.addView(Ui.text(ctx(), T.t(label), 14, col(R.color.textPrimary), false), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        r.addView(value);
        c.addView(r);
    }

    private void chooseCourse() {
        if (data == null || data.courses.size() < 2) {
            Ui.toast(ctx(), T.t("Only one licensed course is installed."));
            return;
        }
        String[] names = new String[data.courses.size()];
        int sel = 0;
        for (int i = 0; i < names.length; i++) {
            names[i] = data.courses.get(i).title;
            if (data.courses.get(i).courseId.equals(courseId)) sel = i;
        }
        new AlertDialog.Builder(ctx()).setTitle(T.t("Change course")).setSingleChoiceItems(names, sel, (dlg, w) -> {
            dlg.dismiss();
            courseId = data.courses.get(w).courseId;
            rebuildFromTop();
        }).show();
    }

    private void start(final Exams.Summary s) {
        final Intent i = new Intent(ctx(), ExamActivity.class);
        if (s.inProgressAttemptId != null) {
            startActivity(i.putExtra(ExamActivity.EXTRA_ATTEMPT, s.inProgressAttemptId));
            return;
        }
        i.putExtra(ExamActivity.EXTRA_COURSE, s.courseId).putExtra(ExamActivity.EXTRA_ASSESSMENT, s.assessment.optString("id"));
        int minutes = s.assessment.optInt("durationMinutes");
        String msg = (minutes > 0 ? T.t("Time limit") + ": " + T.t("{n} min", "n", minutes) + "\n\n" + T.t("The timer starts now and keeps running even if you leave. When the time is up, the assessment is submitted automatically.")
            : T.t("No time limit")) + (s.attempts > 0 && store.settings().scoreRules.firstAttemptOnly ? "\n\n" + T.t("Only the first attempt of a practice question or assessment changes the score") : "");
        Ui.confirm(ctx(), s.attempts > 0 ? "Retake" : "Start assessment", msg, "Start", false, () -> startActivity(i));
    }

    private void renderResults(LinearLayout b, List<Exams.Result> list) {
        if (list.isEmpty()) {
            empty(b, R.drawable.ic_award, "No assessment results yet", "Take an assessment to see your results here.");
            return;
        }
        LinearLayout c = card(b, "Assessment History", R.drawable.ic_history);
        for (int i = 0; i < list.size(); i++) {
            final Exams.Result r = list.get(i);
            row(c, r.passed ? R.drawable.ic_check_circle_2 : R.drawable.ic_x_circle, r.passed ? R.color.green : R.color.red, r.passed ? R.color.tintGreen : R.color.tintRed,
                r.assessmentTitle, Ui.relative(r.submittedAt) + "  ·  " + Ui.num(r.score) + "/" + Ui.num(r.totalScore), Ui.num(r.percent) + "%",
                v -> startActivity(new Intent(ctx(), ResultActivity.class).putExtra(ResultActivity.EXTRA_ATTEMPT, r.attemptId)));
            if (i < list.size() - 1) divider(c);
        }
    }
}
