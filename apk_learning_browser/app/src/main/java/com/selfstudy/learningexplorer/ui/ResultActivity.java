package com.selfstudy.learningexplorer.ui;

import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import com.google.android.material.button.MaterialButton;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.data.Exams;
import com.selfstudy.learningexplorer.data.Store;

import org.json.JSONArray;
import org.json.JSONObject;

/** Examination result and answer review (SRS 6.4 "view examination results"). */
public final class ResultActivity extends AppCompatActivity {
    public static final String EXTRA_ATTEMPT = "attemptId";
    public static final String EXTRA_AUTO = "auto";

    private Store store;
    private static final String STATE_SCROLL = "scrollY";
    private LinearLayout body;
    private ScrollView scroll;

    private static final class Data {
        Exams.Result result;
        Exams.Attempt attempt;
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = Store.get(this);
        if (store.student() == null) {
            finish();
            return;
        }
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.color(this, R.color.background));
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundResource(R.drawable.bg_gradient);
        bar.setPadding(dp(4), dp(8), dp(12), dp(8));
        ImageView back = new ImageView(this);
        back.setImageResource(R.drawable.ic_arrow_left);
        Ui.tint(back, Color.WHITE);
        back.setPadding(dp(10), dp(10), dp(10), dp(10));
        back.setOnClickListener(v -> finish());
        bar.addView(back, new LinearLayout.LayoutParams(dp(46), dp(46)));
        bar.addView(Ui.text(this, T.t("Result"), 20, Color.WHITE, true));
        root.addView(bar);
        ScrollView sv = new ScrollView(this);
        scroll = sv;
        body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        int p = (int) getResources().getDimension(R.dimen.page_padding);
        body.setPadding(p, p, p, p);
        sv.addView(body);
        root.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);
        final String id = getIntent().getStringExtra(EXTRA_ATTEMPT);
        final int scrollY = saved == null ? 0 : saved.getInt(STATE_SCROLL, 0);
        final android.view.View spin = Ui.spinner(this);
        body.addView(spin);
        final Throwable[] failure = new Throwable[1];
        Ui.run(this, () -> {
            try {
                Data d = new Data();
                d.result = store.exams.result(id);
                d.attempt = store.exams.view(id);
                return d;
            } catch (Exception e) {
                failure[0] = e;
                return null;
            }
        }, d -> {
            body.removeView(spin);
            if (d == null) {
                Ui.errorAndFinish(this, failure[0]);
                return;
            }
            render(d);
            // Back to the same place in the answer review after a rotation.
            if (scrollY > 0) scroll.post(() -> scroll.scrollTo(0, scrollY));
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (scroll != null) out.putInt(STATE_SCROLL, scroll.getScrollY());
    }

    private int dp(float v) {
        return Ui.dp(this, v);
    }

    private LinearLayout card(String title) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackgroundResource(R.drawable.bg_card);
        c.setPadding(dp(16), dp(14), dp(16), dp(14));
        if (title != null) c.addView(Ui.text(this, T.t(title), 17, Ui.color(this, R.color.textPrimary), true), Ui.lpMargins(this, ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 8));
        body.addView(c, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        return c;
    }

    private void render(Data d) {
        Exams.Result r = d.result;
        LinearLayout head = card(null);
        head.setGravity(Gravity.CENTER_HORIZONTAL);
        head.addView(Ui.text(this, r.assessmentTitle, 18, Ui.color(this, R.color.textPrimary), true));
        head.addView(Ui.text(this, r.courseTitle, 14, Ui.color(this, R.color.textSecondary), false));
        TextView score = Ui.text(this, Ui.num(r.score) + " / " + Ui.num(r.totalScore), 40, Ui.color(this, r.passed ? R.color.green : R.color.red), true);
        score.setPadding(0, dp(10), 0, 0);
        head.addView(score);
        head.addView(Ui.text(this, T.t(r.passed ? "Congratulations, you passed!" : "Not passed this time"), 17, Ui.color(this, r.passed ? R.color.green : R.color.red), true));
        if (r.autoSubmitted) head.addView(Ui.text(this, T.t("Time was up, so the assessment was submitted automatically."), 13, Ui.color(this, R.color.amber), false));
        LinearLayout facts = card(null);
        kv(facts, "Percent", Ui.num(r.percent) + "%");
        kv(facts, "Passing score", Ui.num(r.passingScore));
        kv(facts, "Correct answers", r.correctCount + " / " + r.questionCount);
        kv(facts, "Time used", Ui.duration(r.durationSeconds));
        kv(facts, "Date", Ui.dateTime(r.submittedAt));
        kv(facts, "Learning score change", (r.scoreDelta > 0 ? "+" : "") + r.scoreDelta);

        if (r.byCategory.length() > 0) {
            LinearLayout cat = card("Results by ability category");
            for (int i = 0; i < r.byCategory.length(); i++) {
                JSONObject c = r.byCategory.optJSONObject(i);
                LinearLayout row = new LinearLayout(this);
                row.addView(Ui.text(this, T.t(c.optString("name")), 14, Ui.color(this, R.color.textPrimary), false), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
                row.addView(Ui.text(this, Ui.num(c.optDouble("percent")) + "%", 14, Ui.color(this, R.color.textPrimary), true));
                cat.addView(row);
                ProgressBar pb = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
                pb.setMax(100);
                pb.setProgress((int) Math.round(c.optDouble("percent")));
                pb.setProgressDrawable(getResources().getDrawable(R.drawable.progress_blue));
                cat.addView(pb, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, dp(10), 0, 4, 0, 10));
            }
        }
        LinearLayout sum = card("Summary Report");
        list(sum, "Strong areas", r.strongAreas);
        list(sum, "Weak areas", r.weakAreas);
        list(sum, "Sections to review", r.sectionsToReview);

        LinearLayout rev = card("Review answers");
        for (int i = 0; i < d.attempt.questions.size(); i++) {
            JSONObject q = d.attempt.questions.get(i);
            double f = r.questionFractions.optDouble(q.optString("id"), 0);
            TextView h = Ui.text(this, T.t("Question {i} of {n}", "i", i + 1, "n", d.attempt.questions.size()) + "  ·  " + (f >= 0.999 ? T.t("Correct") : f > 0 ? T.t("Not fully correct") + " (" + Math.round(f * 100) + "%)" : T.t("Not correct")),
                13, Ui.color(this, f >= 0.999 ? R.color.green : R.color.red), true);
            h.setPadding(0, dp(i == 0 ? 0 : 14), 0, dp(4));
            rev.addView(h);
            QuestionView qv = new QuestionView(this, q, d.attempt.courseId);
            qv.setResponse(d.attempt.responses.optJSONObject(q.optString("id")));
            qv.showCorrect();
            rev.addView(qv);
        }
        MaterialButton done = new MaterialButton(this);
        done.setText(T.t("Back to assessments"));
        done.setOnClickListener(v -> finish());
        body.addView(done);
    }

    private void kv(LinearLayout parent, String key, String value) {
        LinearLayout r = new LinearLayout(this);
        r.setPadding(0, dp(4), 0, dp(4));
        r.addView(Ui.text(this, T.t(key), 14, Ui.color(this, R.color.textSecondary), false), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        r.addView(Ui.text(this, value, 14, Ui.color(this, R.color.textPrimary), true));
        parent.addView(r);
    }

    private void list(LinearLayout parent, String title, JSONArray items) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < items.length(); i++) b.append(i > 0 ? ", " : "").append(T.t(items.optString(i)));
        kv(parent, title, b.length() == 0 ? "-" : b.toString());
    }
}
