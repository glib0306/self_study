package com.selfstudy.learningexplorer.ui;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import com.google.android.material.button.MaterialButton;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.data.Exams;
import com.selfstudy.learningexplorer.data.Store;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Date;

/**
 * Examination interface (SRS 9): one question at a time with a navigator,
 * flags, a countdown and autosave. The attempt lives in the database, so
 * leaving the app does not stop the timer; when time is up the attempt is
 * submitted automatically with the saved answers.
 */
public final class ExamActivity extends AppCompatActivity {
    public static final String EXTRA_COURSE = "courseId";
    public static final String EXTRA_ASSESSMENT = "assessmentId";
    public static final String EXTRA_ATTEMPT = "attemptId";
    private static final String STATE_RESPONSES = "responses";
    private static final String STATE_FLAGGED = "flagged";
    private static final String STATE_INDEX = "index";

    private Store store;
    private Exams.Attempt attempt;
    private JSONObject responses = new JSONObject();
    private JSONArray flagged = new JSONArray();
    private int index;
    private QuestionView current;
    private LinearLayout questionBox;
    private LinearLayout navigator;
    private TextView timer;
    private TextView counter;
    private ImageView flag;
    private MaterialButton prev;
    private MaterialButton next;
    private long deadline;
    private boolean submitting;
    private final Runnable tick = this::tick;
    private final Runnable autosave = this::save;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = Store.get(this);
        if (store.student() == null) {
            finish();
            return;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // After a rotation the same attempt is reopened (not started again) with the answers not yet autosaved.
        final String attemptId = saved != null && saved.getString(EXTRA_ATTEMPT) != null ? saved.getString(EXTRA_ATTEMPT) : getIntent().getStringExtra(EXTRA_ATTEMPT);
        final String courseId = getIntent().getStringExtra(EXTRA_COURSE);
        final String assessmentId = getIntent().getStringExtra(EXTRA_ASSESSMENT);
        final Bundle restored = saved != null && saved.getString(EXTRA_ATTEMPT) != null ? saved : null;
        setContentView(Ui.spinner(this));
        final Throwable[] failure = new Throwable[1];
        Ui.run(this, () -> {
            try {
                return attemptId != null ? store.exams.view(attemptId) : store.exams.start(courseId, assessmentId);
            } catch (Exception e) {
                failure[0] = e;
                return null;
            }
        }, a -> {
            if (a == null) {
                // Without the attempt the screen is empty: explain and go back.
                Ui.errorAndFinish(this, failure[0]);
                return;
            }
            attempt = a;
            if (!"in_progress".equals(a.status)) {
                openResult(true);
                return;
            }
            responses = a.responses;
            flagged = a.flagged;
            index = a.currentIndex;
            if (restored != null) {
                try {
                    responses = new JSONObject(restored.getString(STATE_RESPONSES, "{}"));
                    flagged = new JSONArray(restored.getString(STATE_FLAGGED, "[]"));
                } catch (Exception ignored) {
                    // keep the saved answers
                }
                index = restored.getInt(STATE_INDEX, index);
                save();
            }
            index = Math.max(0, Math.min(a.questions.size() - 1, index));
            Date d = LicenseToken.parseIso(a.deadlineAt);
            deadline = d == null ? 0 : d.getTime();
            build();
            showQuestion();
            tick();
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (attempt == null || submitting) return;
        out.putString(EXTRA_ATTEMPT, attempt.id);
        out.putString(STATE_RESPONSES, responses.toString());
        out.putString(STATE_FLAGGED, flagged.toString());
        out.putInt(STATE_INDEX, index);
    }

    private int dp(float v) {
        return Ui.dp(this, v);
    }

    private void build() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.color(this, R.color.background));
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundResource(R.drawable.bg_gradient);
        bar.setPadding(dp(14), dp(10), dp(10), dp(10));
        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        TextView course = Ui.text(this, attempt.courseTitle, 12, 0xFFD6E2FF, false);
        course.setSingleLine(true);
        course.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(course);
        TextView title = Ui.text(this, attempt.assessment.optString("title"), 18, Color.WHITE, true);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(title);
        bar.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        timer = Ui.text(this, "", 20, Color.WHITE, true);
        timer.setCompoundDrawablesWithIntrinsicBounds(R.drawable.ic_timer_white, 0, 0, 0);
        timer.setCompoundDrawablePadding(dp(6));
        bar.addView(timer);
        root.addView(bar);

        HorizontalScrollView hs = new HorizontalScrollView(this);
        hs.setBackgroundColor(Ui.color(this, R.color.surface));
        navigator = new LinearLayout(this);
        navigator.setPadding(dp(10), dp(8), dp(10), dp(8));
        hs.addView(navigator);
        root.addView(hs);

        LinearLayout info = new LinearLayout(this);
        info.setGravity(Gravity.CENTER_VERTICAL);
        info.setPadding(dp(16), dp(10), dp(8), 0);
        counter = Ui.text(this, "", 15, Ui.color(this, R.color.primary), true);
        info.addView(counter, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        flag = new ImageView(this);
        flag.setImageResource(R.drawable.ic_flag);
        flag.setPadding(dp(10), dp(10), dp(10), dp(10));
        flag.setContentDescription(T.t("Flag for review"));
        flag.setOnClickListener(v -> toggleFlag());
        info.addView(flag, new LinearLayout.LayoutParams(dp(44), dp(44)));
        root.addView(info);

        ScrollView sv = new ScrollView(this);
        questionBox = new LinearLayout(this);
        questionBox.setOrientation(LinearLayout.VERTICAL);
        int p = (int) getResources().getDimension(R.dimen.page_padding);
        questionBox.setPadding(p, dp(6), p, p);
        sv.addView(questionBox);
        root.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        LinearLayout bottom = new LinearLayout(this);
        bottom.setBackgroundColor(Ui.color(this, R.color.surface));
        bottom.setPadding(dp(10), dp(6), dp(10), dp(6));
        prev = new MaterialButton(this, null, R.attr.leOutlinedButtonStyle);
        prev.setText(T.t("Previous"));
        prev.setOnClickListener(v -> move(-1));
        MaterialButton submit = new MaterialButton(this);
        submit.setText(T.t("Submit"));
        submit.setBackgroundTintList(android.content.res.ColorStateList.valueOf(Ui.color(this, R.color.green)));
        submit.setOnClickListener(v -> confirmSubmit());
        next = new MaterialButton(this, null, R.attr.leOutlinedButtonStyle);
        next.setText(T.t("Next"));
        next.setOnClickListener(v -> move(1));
        bottom.addView(prev, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        LinearLayout.LayoutParams mid = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
        mid.leftMargin = dp(8);
        mid.rightMargin = dp(8);
        bottom.addView(submit, mid);
        bottom.addView(next, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        root.addView(bottom);
        setContentView(root);
    }

    private boolean isFlagged(String id) {
        for (int i = 0; i < flagged.length(); i++) if (id.equals(flagged.optString(i))) return true;
        return false;
    }

    private void renderNavigator() {
        navigator.removeAllViews();
        for (int i = 0; i < attempt.questions.size(); i++) {
            String id = attempt.questions.get(i).optString("id");
            boolean answered = responses.optJSONObject(id) != null;
            boolean fl = isFlagged(id);
            TextView n = Ui.text(this, String.valueOf(i + 1), 15, i == index ? Color.WHITE : Ui.color(this, R.color.textPrimary), true);
            n.setGravity(Gravity.CENTER);
            int bg = i == index ? Ui.color(this, R.color.primary) : fl ? Ui.color(this, R.color.tintAmber) : answered ? Ui.color(this, R.color.tintGreen) : Ui.color(this, R.color.surfaceAlt);
            n.setBackground(Ui.rounded(bg, dp(10)));
            final int target = i;
            n.setOnClickListener(v -> {
                save();
                index = target;
                showQuestion();
            });
            navigator.addView(n, Ui.lpMargins(this, dp(42), dp(42), 0, 0, 8, 0));
        }
    }

    private void showQuestion() {
        JSONObject q = attempt.questions.get(index);
        questionBox.removeAllViews();
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.bg_card);
        card.setPadding(dp(16), dp(14), dp(16), dp(16));
        current = new QuestionView(this, q, attempt.courseId);
        current.setResponse(responses.optJSONObject(q.optString("id")));
        current.setOnChange(() -> {
            try {
                JSONObject r = current.response();
                if (r == null) responses.remove(q.optString("id"));
                else responses.put(q.optString("id"), r);
            } catch (Exception ignored) {
                // keep the previous answer
            }
            renderNavigator();
            Ui.removeCallbacks(autosave);
            Ui.postDelayed(autosave, 1200);
        });
        card.addView(current);
        questionBox.addView(card);
        counter.setText(T.t("Question {i} of {n}", "i", index + 1, "n", attempt.questions.size()) + "  ·  " + T.t("Score: {n} points", "n", Ui.num(q.optDouble("weight", 1))));
        Ui.tint(flag, Ui.color(this, isFlagged(q.optString("id")) ? R.color.amber : R.color.textSecondary));
        prev.setEnabled(index > 0);
        next.setEnabled(index < attempt.questions.size() - 1);
        renderNavigator();
    }

    private void toggleFlag() {
        String id = attempt.questions.get(index).optString("id");
        JSONArray out = new JSONArray();
        boolean was = false;
        for (int i = 0; i < flagged.length(); i++) {
            if (id.equals(flagged.optString(i))) was = true;
            else out.put(flagged.optString(i));
        }
        if (!was) out.put(id);
        flagged = out;
        Ui.tint(flag, Ui.color(this, !was ? R.color.amber : R.color.textSecondary));
        renderNavigator();
        save();
    }

    private void move(int d) {
        int i = index + d;
        if (i < 0 || i >= attempt.questions.size()) return;
        save();
        index = i;
        showQuestion();
    }

    /** Autosave; when the time is over the attempt was submitted and the result opens. */
    private void save() {
        if (attempt == null || submitting) return;
        // Copies: the worker serialises them while the student keeps answering on the main thread.
        final JSONObject r = copy(responses);
        final JSONArray f = copy(flagged);
        final int i = index;
        Ui.run(this, () -> store.exams.save(attempt.id, r, f, i), stillOpen -> {
            if (!stillOpen && !submitting) {
                submitting = true;
                openResult(true);
            }
        });
    }

    private static JSONObject copy(JSONObject o) {
        try {
            return new JSONObject(o.toString());
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static JSONArray copy(JSONArray a) {
        try {
            return new JSONArray(a.toString());
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private void tick() {
        if (attempt == null || !Ui.alive(this)) return;
        if (deadline <= 0) timer.setText(T.t("No time limit"));
        else {
            long left = Math.max(0, deadline - System.currentTimeMillis());
            timer.setText(Ui.duration(left / 1000));
            timer.setTextColor(left < 60000 ? Ui.color(this, R.color.scoreYellow) : Color.WHITE);
            if (left == 0 && !submitting) {
                submit(true);
                return;
            }
        }
        Ui.postDelayed(tick, 1000);
    }

    private void confirmSubmit() {
        int unanswered = 0;
        for (JSONObject q : attempt.questions) if (responses.optJSONObject(q.optString("id")) == null) unanswered++;
        String msg = (unanswered > 0 ? T.t("{n} question(s) are not answered.", "n", unanswered) + "\n\n" : "") + T.t("You cannot change your answers after submitting.");
        Ui.confirm(this, "Submit assessment?", msg, "Submit Assessment", false, () -> submit(false));
    }

    private void submit(boolean timeUp) {
        if (submitting) return;
        submitting = true;
        Ui.removeCallbacks(autosave);
        final JSONObject r = copy(responses);
        Ui.run(this, () -> {
            try {
                return store.exams.submit(attempt.id, r, timeUp);
            } catch (Exception e) {
                // Allow another try (the error is shown); autosave goes on meanwhile.
                Ui.post(() -> {
                    submitting = false;
                    if (timeUp) Ui.postDelayed(tick, 3000);
                });
                throw e;
            }
        }, res -> {
            if (timeUp || res.autoSubmitted) Ui.toast(this, T.t("Time was up, so the assessment was submitted automatically."));
            openResult(false);
        });
    }

    private void openResult(boolean auto) {
        startActivity(new Intent(this, ResultActivity.class).putExtra(ResultActivity.EXTRA_ATTEMPT, attempt.id).putExtra(ResultActivity.EXTRA_AUTO, auto));
        finish();
    }

    @Override
    public void onBackPressed() {
        if (attempt == null) {
            super.onBackPressed();
            return;
        }
        Ui.confirm(this, "Leave the assessment?", T.t("Your answers are saved and you can resume later, but the timer keeps running."), "Leave", false, () -> {
            save();
            finish();
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (!submitting) save();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        Ui.removeCallbacks(tick);
        Ui.removeCallbacks(autosave);
    }
}
