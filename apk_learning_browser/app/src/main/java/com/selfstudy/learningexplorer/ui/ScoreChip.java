package com.selfstudy.learningexplorer.ui;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.selfstudy.learningexplorer.R;

/**
 * Learning score pill in every page's app bar (the same idea as the Windows
 * sidebar score card): a gradient by level, the score counting up to its new
 * value, a short "+N"/"-N" bubble when it changed and a red locked state.
 */
public final class ScoreChip {
    private ScoreChip() {}

    /** Score shown last time, so the next chip can animate the change. */
    private static String lastStudent;
    private static int lastScore = Integer.MIN_VALUE;

    private static int[] colors(int score, boolean locked) {
        if (locked || score <= 0) return new int[] {0xFFB91C1C, 0xFFF43F5E};
        if (score < 200) return new int[] {0xFFEA580C, 0xFFFACC15};
        if (score < 500) return new int[] {0xFF6366F1, 0xFF22D3EE};
        if (score < 800) return new int[] {0xFF059669, 0xFF22D3EE};
        return new int[] {0xFF7C3AED, 0xFFF472B6};
    }

    public static View create(Context c, String studentId, int score, boolean locked, View.OnClickListener click) {
        int[] g = colors(score, locked);
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, g);
        bg.setCornerRadius(Ui.dp(c, 20));
        bg.setStroke(Ui.dp(c, 1), 0x59FFFFFF);

        LinearLayout pill = new LinearLayout(c);
        pill.setOrientation(LinearLayout.HORIZONTAL);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setBackground(bg);
        pill.setPadding(Ui.dp(c, 5), Ui.dp(c, 4), Ui.dp(c, 12), Ui.dp(c, 4));
        if (android.os.Build.VERSION.SDK_INT >= 21) pill.setElevation(Ui.dp(c, 3));

        FrameLayout iconBox = new FrameLayout(c);
        iconBox.setBackground(Ui.rounded(0x40FFFFFF, Ui.dp(c, 14)));
        ImageView icon = new ImageView(c);
        icon.setImageResource(locked || score <= 0 ? R.drawable.ic_lock : R.drawable.ic_star);
        Ui.tint(icon, Color.WHITE);
        FrameLayout.LayoutParams ilp = new FrameLayout.LayoutParams(Ui.dp(c, 16), Ui.dp(c, 16), Gravity.CENTER);
        iconBox.addView(icon, ilp);
        pill.addView(iconBox, new LinearLayout.LayoutParams(Ui.dp(c, 28), Ui.dp(c, 28)));

        LinearLayout col = new LinearLayout(c);
        col.setOrientation(LinearLayout.VERTICAL);
        TextView caption = Ui.text(c, T.t(locked || score <= 0 ? "Locked" : "Learning score").toUpperCase(java.util.Locale.ROOT), 8.5f, 0xE6FFFFFF, true);
        if (android.os.Build.VERSION.SDK_INT >= 21) caption.setLetterSpacing(0.06f);
        caption.setSingleLine(true);
        final TextView number = Ui.text(c, String.valueOf(score), 17, Color.WHITE, true);
        number.setSingleLine(true);
        number.setIncludeFontPadding(false);
        number.setShadowLayer(Ui.dp(c, 3), 0, Ui.dp(c, 1), 0x40000000);
        col.addView(caption);
        col.addView(number);
        pill.addView(col, Ui.lpMargins(c, LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT, 7, 0, 0, 0));

        // "+N" / "-N" bubble and count-up when the score changed since the last chip of this student.
        final boolean changed = studentId != null && studentId.equals(lastStudent) && lastScore != Integer.MIN_VALUE && lastScore != score;
        final int from = lastScore;
        lastStudent = studentId;
        lastScore = score;
        if (changed) {
            final int delta = score - from;
            TextView bubble = Ui.text(c, (delta > 0 ? "+" : "") + delta, 11, delta > 0 ? 0xFF047857 : 0xFFB91C1C, true);
            bubble.setBackground(Ui.rounded(0xF2FFFFFF, Ui.dp(c, 10)));
            bubble.setPadding(Ui.dp(c, 6), Ui.dp(c, 1), Ui.dp(c, 6), Ui.dp(c, 1));
            pill.addView(bubble, Ui.lpMargins(c, LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT, 6, 0, 0, 0));
            bubble.setAlpha(0f);
            bubble.setTranslationY(Ui.dp(c, 6));
            bubble.animate().alpha(1f).translationY(0).setDuration(250).withEndAction(() ->
                bubble.animate().alpha(0f).translationY(-Ui.dp(c, 6)).setStartDelay(1800).setDuration(400).withEndAction(() -> bubble.setVisibility(View.GONE)).start()).start();
            ValueAnimator va = ValueAnimator.ofInt(from, score);
            va.setDuration(650);
            va.setInterpolator(new DecelerateInterpolator());
            va.addUpdateListener(a -> number.setText(String.valueOf(a.getAnimatedValue())));
            va.start();
        }

        pill.setContentDescription(T.t("Learning score") + ": " + score);
        pill.setClickable(true);
        pill.setFocusable(true);
        if (click != null) pill.setOnClickListener(click);
        return pill;
    }
}
