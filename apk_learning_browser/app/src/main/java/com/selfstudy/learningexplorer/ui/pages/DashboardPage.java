package com.selfstudy.learningexplorer.ui.pages;

import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.data.Reports;
import com.selfstudy.learningexplorer.data.Student;
import com.selfstudy.learningexplorer.ui.ReaderActivity;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

/** Dashboard (mockup 2): welcome with the learning score, overview, progress and recent activity. */
public final class DashboardPage extends Page {
    @Override
    protected void build(LinearLayout root) {
        root.addView(header("Dashboard", R.drawable.ic_home));
        LinearLayout welcome = new LinearLayout(ctx());
        welcome.setOrientation(LinearLayout.HORIZONTAL);
        welcome.setGravity(Gravity.CENTER_VERTICAL);
        welcome.setBackgroundResource(R.drawable.bg_gradient);
        welcome.setPadding(dp(20), dp(10), dp(20), dp(22));
        Student me = store.student();
        TextView avatar = Ui.text(ctx(), me.initials(), 22, col(R.color.primary), true);
        avatar.setGravity(Gravity.CENTER);
        avatar.setBackgroundResource(R.drawable.bg_round);
        welcome.addView(avatar, new LinearLayout.LayoutParams(dp(62), dp(62)));
        LinearLayout wt = new LinearLayout(ctx());
        wt.setOrientation(LinearLayout.VERTICAL);
        wt.setPadding(dp(16), 0, 0, 0);
        wt.addView(Ui.text(ctx(), T.t("Welcome, {name}", "name", me.displayName), 22, Color.WHITE, true));
        final TextView score = Ui.text(ctx(), "", 16, Color.WHITE, false);
        wt.addView(score);
        welcome.addView(wt, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        root.addView(welcome);
        final LinearLayout b = scrollBody(root);
        async(() -> store.reports.dashboard(), d -> render(b, score, d));
    }

    private void render(LinearLayout b, TextView score, Reports.Dashboard d) {
        boolean initial = d.score == d.initialScore && d.assessments == 0;
        String label = T.t(initial ? "Initial Learning Score" : "Learning score") + ": ";
        String pts = d.score + " " + T.t("points");
        android.text.SpannableString s = new android.text.SpannableString(label + pts);
        s.setSpan(new android.text.style.ForegroundColorSpan(col(R.color.scoreYellow)), label.length(), s.length(), 0);
        s.setSpan(new android.text.style.StyleSpan(android.graphics.Typeface.BOLD), label.length(), s.length(), 0);
        score.setText(s);

        sectionTitle(b, "My Learning Overview");
        int columns = columns(R.integer.stat_columns);
        LinearLayout[] grid = grid(b, 4, columns);
        cell(grid, 0, columns, stat(R.drawable.ic_book_open, R.color.blue, R.color.surface, "Courses", String.valueOf(d.courses)));
        cell(grid, 1, columns, stat(R.drawable.ic_play_circle, R.color.purple, R.color.surface, "In Progress", String.valueOf(d.inProgress)));
        cell(grid, 2, columns, stat(R.drawable.ic_check_circle_2, R.color.green, R.color.surface, "Completed", String.valueOf(d.completed)));
        cell(grid, 3, columns, stat(R.drawable.ic_calendar_check, R.color.blue, R.color.surface, "Assessments", String.valueOf(d.assessments)));
        fillGrid(grid, 4, columns);
        for (LinearLayout row : grid)
            for (int i = 0; i < row.getChildCount(); i++) row.getChildAt(i).setBackgroundResource(R.drawable.bg_card);

        LinearLayout prog = card(b, null, 0);
        LinearLayout ph = new LinearLayout(ctx());
        ph.addView(Ui.text(ctx(), T.t("Learning Progress"), 19, col(R.color.textPrimary), true), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        ph.addView(Ui.text(ctx(), d.overallPercent + "%", 19, col(R.color.primary), true));
        prog.addView(ph, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 10));
        progress(prog, d.overallPercent);

        if (d.continueCourse != null) {
            final Reports.CourseSummary c = d.continueCourse;
            LinearLayout cc = card(b, "Continue Learning", R.drawable.ic_play_circle);
            String where = c.lastSectionTitle != null ? T.t("Continue") + ": " + c.lastChapterTitle + " · " + c.lastSectionTitle : c.progressPercent + "% · " + T.t("Not started yet");
            row(cc, R.drawable.ic_monitor_play, R.color.blue, R.color.tintBlue, c.title, where, null, v -> continueCourse(c));
        }

        LinearLayout act = card(b, "Recent Activity", 0);
        if (d.activities.isEmpty()) empty(act, R.drawable.ic_activity, "No activity yet", "Import a .pau course package to start learning.");
        for (int i = 0; i < d.activities.size(); i++) {
            ContentValues a = d.activities.get(i);
            String kind = a.getAsString("kind");
            int icon = "exam".equals(kind) ? R.drawable.ic_clipboard_check : "license".equals(kind) ? R.drawable.ic_key_round : "import".equals(kind) ? R.drawable.ic_upload
                : "login".equals(kind) ? R.drawable.ic_log_in : "practice".equals(kind) ? R.drawable.ic_check_circle_2 : R.drawable.ic_monitor_play;
            int color = "exam".equals(kind) ? R.color.green : "license".equals(kind) ? R.color.purple : R.color.blue;
            int tint = "exam".equals(kind) ? R.color.tintGreen : "license".equals(kind) ? R.color.tintPurple : R.color.tintBlue;
            String target = "exam".equals(kind) ? "assessments" : "license".equals(kind) ? "license" : "import".equals(kind) ? "courses" : "section".equals(kind) || "practice".equals(kind) ? "learning" : null;
            String detail = T.t(a.getAsString("detail")) + "  ·  " + Ui.relative(a.getAsString("at"));
            row(act, icon, color, tint, activityTitle(a.getAsString("title")), detail, null, target == null ? null : v -> main().show(target, null));
            if (i < d.activities.size() - 1) divider(act);
        }
    }

    private void continueCourse(Reports.CourseSummary c) {
        if (!"active".equals(c.license)) {
            main().show("courses", null);
            return;
        }
        if (c.lastSectionId != null) startActivity(new Intent(ctx(), ReaderActivity.class).putExtra(ReaderActivity.EXTRA_COURSE, c.courseId).putExtra(ReaderActivity.EXTRA_SECTION, c.lastSectionId));
        else {
            android.os.Bundle a = new android.os.Bundle();
            a.putString(LearningPage.ARG_COURSE, c.courseId);
            main().show("learning", a);
        }
    }
}
