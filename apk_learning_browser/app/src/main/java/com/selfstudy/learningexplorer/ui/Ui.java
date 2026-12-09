package com.selfstudy.learningexplorer.ui;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AlertDialog;
import androidx.core.content.ContextCompat;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;

import java.text.DateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Small helpers shared by the screens: background work, dialogs, formatting and view building. */
public final class Ui {
    private static final ExecutorService WORKER = Executors.newFixedThreadPool(2);
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private Ui() {}

    public interface Task<R> {
        R run() throws Exception;
    }

    public interface Done<R> {
        void done(R result);
    }

    /**
     * Runs work off the main thread and delivers the result (or a readable
     * error dialog) on the main thread, unless the activity is gone.
     */
    public static <R> void run(final Activity a, final Task<R> task, final Done<R> done) {
        run(a, task, done, null);
    }

    /**
     * Like {@link #run(Activity, Task, Done)}; {@code always} runs first on the
     * main thread after success or failure (re-enable buttons, close progress
     * dialogs), even when the activity is gone.
     */
    public static <R> void run(final Activity a, final Task<R> task, final Done<R> done, final Runnable always) {
        WORKER.execute(() -> {
            R result = null;
            Throwable failure = null;
            try {
                result = task.run();
            } catch (Throwable e) {
                failure = e;
            }
            final R r = result;
            final Throwable e = failure;
            MAIN.post(() -> {
                if (always != null) always.run();
                // A rotated or closed screen must not get the result: its views and window are gone.
                if (!alive(a)) return;
                if (e != null) error(a, e);
                else if (done != null) done.done(r);
            });
        });
    }

    /** False once the activity is finishing or destroyed (dialogs would crash with a bad window token). */
    public static boolean alive(Activity a) {
        return a != null && !a.isFinishing() && !(Build.VERSION.SDK_INT >= 17 && a.isDestroyed());
    }

    /** Closes a dialog without crashing when its window was already removed (screen rotated meanwhile). */
    public static void dismiss(android.app.Dialog d) {
        try {
            if (d != null && d.isShowing()) d.dismiss();
        } catch (IllegalArgumentException ignored) {
            // the window is already gone
        }
    }

    public static void post(Runnable r) {
        MAIN.post(r);
    }

    public static void postDelayed(Runnable r, long ms) {
        MAIN.postDelayed(r, ms);
    }

    public static void removeCallbacks(Runnable r) {
        MAIN.removeCallbacks(r);
    }

    /** Meaningful error messages (SRS 7.3): student-facing text as is, anything else generic. */
    public static String message(Throwable e) {
        if (e instanceof UserException) return T.t(e.getMessage());
        if (e instanceof IllegalStateException && e.getMessage() != null) return T.t(e.getMessage());
        if (e instanceof OutOfMemoryError) return T.t("Not enough memory to open this content.");
        return T.t("Something went wrong") + (e.getMessage() == null ? "." : ": " + e.getMessage());
    }

    public static void error(Context c, Throwable e) {
        new AlertDialog.Builder(c).setTitle(T.t("Error")).setMessage(message(e)).setPositiveButton(T.t("OK"), null).show();
    }

    /** Error for a screen that cannot work without the data it failed to load: it closes after the message. */
    public static void errorAndFinish(final Activity a, Throwable e) {
        if (!alive(a)) return;
        new AlertDialog.Builder(a).setTitle(T.t("Error")).setMessage(message(e)).setPositiveButton(T.t("OK"), null)
            .setOnDismissListener(d -> a.finish()).show();
    }

    /** A centred spinner shown while a screen loads its content. */
    public static View spinner(Context c) {
        FrameLayout f = new FrameLayout(c);
        android.widget.ProgressBar p = new android.widget.ProgressBar(c);
        p.setIndeterminate(true);
        f.addView(p, new FrameLayout.LayoutParams(dp(c, 40), dp(c, 40), Gravity.CENTER));
        f.setPadding(0, dp(c, 32), 0, dp(c, 32));
        return f;
    }

    public static void info(Context c, String title, String message) {
        new AlertDialog.Builder(c).setTitle(T.t(title)).setMessage(message).setPositiveButton(T.t("OK"), null).show();
    }

    public static void toast(Context c, String text) {
        Toast.makeText(c, text, Toast.LENGTH_SHORT).show();
    }

    public static void confirm(Context c, String title, String message, String okLabel, boolean danger, Runnable onOk) {
        AlertDialog d = new AlertDialog.Builder(c).setTitle(T.t(title)).setMessage(message).setNegativeButton(T.t("Cancel"), null)
            .setPositiveButton(T.t(okLabel), (x, y) -> onOk.run()).show();
        if (danger) d.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(ContextCompat.getColor(c, R.color.red));
    }

    public interface TextResult {
        void text(String value);
    }

    public static void prompt(Context c, String title, String message, String initial, boolean password, int lines, TextResult onOk) {
        final EditText input = new EditText(c);
        input.setText(initial == null ? "" : initial);
        if (password) input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        else if (lines > 1) {
            input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            input.setMinLines(lines);
            input.setGravity(Gravity.TOP);
        }
        FrameLayout box = new FrameLayout(c);
        int p = dp(c, 20);
        box.setPadding(p, dp(c, 8), p, 0);
        box.addView(input);
        AlertDialog.Builder b = new AlertDialog.Builder(c).setTitle(T.t(title)).setView(box).setNegativeButton(T.t("Cancel"), null)
            .setPositiveButton(T.t("OK"), (x, y) -> onOk.text(input.getText().toString()));
        if (message != null) b.setMessage(message);
        b.show();
    }

    public static int dp(Context c, float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
    }

    public static int color(Context c, int res) {
        return ContextCompat.getColor(c, res);
    }

    public static View inflate(Context c, int layout, ViewGroup parent) {
        View v = LayoutInflater.from(c).inflate(layout, parent, false);
        T.apply(v);
        return v;
    }

    /** Colours an icon; a colour filter works on every Android version (tint lists need 5.0 on plain ImageViews). */
    public static void tint(ImageView v, int color) {
        v.setColorFilter(color, android.graphics.PorterDuff.Mode.SRC_IN);
    }

    /** Diagonal brand gradient with rounded corners (banners, course pictures). */
    public static GradientDrawable gradient(int start, int end, float radiusPx) {
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[] {start, end});
        g.setCornerRadius(radiusPx);
        return g;
    }

    /** Rounded top corners only (selected tab). */
    public static GradientDrawable roundedTop(int fill, float radiusPx) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadii(new float[] {radiusPx, radiusPx, radiusPx, radiusPx, 0, 0, 0, 0});
        return g;
    }

    /** A darker shade of a colour (gradient ends). */
    public static int darker(int color, float factor) {
        return Color.argb(Color.alpha(color), (int) (Color.red(color) * factor), (int) (Color.green(color) * factor), (int) (Color.blue(color) * factor));
    }

    public static GradientDrawable rounded(int fill, float radiusPx) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(radiusPx);
        return g;
    }

    public static TextView text(Context c, String s, float sp, int color, boolean bold) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(t.getTypeface(), android.graphics.Typeface.BOLD);
        return t;
    }

    public static LinearLayout.LayoutParams lp(int w, int h) {
        return new LinearLayout.LayoutParams(w, h);
    }

    public static LinearLayout.LayoutParams lpMargins(Context c, int w, int h, int l, int t, int r, int b) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(w, h);
        p.setMargins(dp(c, l), dp(c, t), dp(c, r), dp(c, b));
        return p;
    }

    /* ---------------- formatting ---------------- */

    public static String date(String iso) {
        Date d = LicenseToken.parseIso(iso);
        return d == null ? "-" : DateFormat.getDateInstance(DateFormat.MEDIUM).format(d);
    }

    public static String dateTime(String iso) {
        Date d = LicenseToken.parseIso(iso);
        return d == null ? "-" : DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(d);
    }

    /** "Today 10:24", "Yesterday 18:02" or a date. */
    public static String relative(String iso) {
        Date d = LicenseToken.parseIso(iso);
        if (d == null) return "-";
        Calendar now = Calendar.getInstance();
        Calendar c = Calendar.getInstance();
        c.setTime(d);
        String time = DateFormat.getTimeInstance(DateFormat.SHORT).format(d);
        if (now.get(Calendar.YEAR) == c.get(Calendar.YEAR) && now.get(Calendar.DAY_OF_YEAR) == c.get(Calendar.DAY_OF_YEAR)) return T.t("Today") + " " + time;
        now.add(Calendar.DAY_OF_YEAR, -1);
        if (now.get(Calendar.YEAR) == c.get(Calendar.YEAR) && now.get(Calendar.DAY_OF_YEAR) == c.get(Calendar.DAY_OF_YEAR)) return T.t("Yesterday") + " " + time;
        return DateFormat.getDateInstance(DateFormat.MEDIUM).format(d);
    }

    public static String duration(long seconds) {
        long h = seconds / 3600;
        long m = (seconds % 3600) / 60;
        long s = seconds % 60;
        return h > 0 ? String.format(Locale.ROOT, "%d:%02d:%02d", h, m, s) : String.format(Locale.ROOT, "%02d:%02d", m, s);
    }

    public static String size(long bytes) {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return String.format(Locale.ROOT, "%.1f KB", bytes / 1024.0);
        if (bytes < 1024L * 1024 * 1024) return String.format(Locale.ROOT, "%.1f MB", bytes / 1048576.0);
        return String.format(Locale.ROOT, "%.2f GB", bytes / 1073741824.0);
    }

    public static String num(double v) {
        return v == Math.floor(v) ? String.valueOf((long) v) : String.format(Locale.ROOT, "%.1f", v);
    }

    /** Course colour from its title (same palette idea as the Windows course icons). */
    public static int courseColor(String title) {
        int[] palette = {0xFF2563EB, 0xFF7C3AED, 0xFF16A34A, 0xFFD97706, 0xFFDB2777, 0xFF0891B2, 0xFF4F46E5, 0xFFEA580C};
        int h = 0;
        for (int i = 0; title != null && i < title.length(); i++) h = h * 31 + title.charAt(i);
        return palette[Math.abs(h % palette.length)];
    }

    public static String courseInitials(String title) {
        if (title == null || title.trim().isEmpty()) return "?";
        String[] w = title.trim().split("\\s+");
        String s = w.length > 1 ? w[0].substring(0, 1) + w[1].substring(0, 1) : w[0].substring(0, Math.min(2, w[0].length()));
        return s.toUpperCase(Locale.ROOT);
    }

    /** The course picture: a rounded square in the course colour (gradient) with its initials in white. */
    public static TextView courseBadge(Context c, String title, int sizeDp) {
        TextView t = new TextView(c);
        int col = courseColor(title);
        t.setText(courseInitials(title));
        t.setGravity(Gravity.CENTER);
        t.setTextColor(Color.WHITE);
        t.setTypeface(t.getTypeface(), android.graphics.Typeface.BOLD);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeDp * 0.34f);
        t.setBackground(gradient(col, darker(col, 0.62f), dp(c, sizeDp * 0.24f)));
        t.setLayoutParams(new LinearLayout.LayoutParams(dp(c, sizeDp), dp(c, sizeDp)));
        return t;
    }
}
