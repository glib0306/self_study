package com.selfstudy.learningexplorer.ui.pages;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.fragment.app.Fragment;

import com.google.android.material.button.MaterialButton;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Licenses;
import com.selfstudy.learningexplorer.data.Store;
import com.selfstudy.learningexplorer.data.Student;
import com.selfstudy.learningexplorer.ui.MainActivity;
import com.selfstudy.learningexplorer.ui.Qr;
import com.selfstudy.learningexplorer.ui.ScanActivity;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

import java.util.List;

/**
 * Base of the signed-in pages: a blue header (menu, title, notifications), a
 * scrolling body and small building blocks (cards, stat tiles, rows) shared
 * by all pages so they look the same.
 */
public abstract class Page extends Fragment {
    private static final String STATE_SCROLL = "pageScrollY";

    protected Store store;
    protected LinearLayout body;
    private LinearLayout root;
    private ScrollView scroll;
    /** Scroll position to return to after a rebuild (results, rotation); 0 = top. */
    private int restoreY;

    @Override
    public View onCreateView(@NonNull LayoutInflater inflater, ViewGroup container, Bundle saved) {
        store = Store.get(requireContext());
        if (saved != null) restoreY = saved.getInt(STATE_SCROLL, 0);
        root = new LinearLayout(getContext());
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.color(requireContext(), R.color.background));
        return root;
    }

    @Override
    public void onResume() {
        super.onResume();
        if (store.student() != null) rebuild();
    }

    @Override
    public void onSaveInstanceState(@NonNull Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt(STATE_SCROLL, scroll != null ? scroll.getScrollY() : restoreY);
    }

    /** Rebuilds the whole page, keeping the scroll position (after an action, coming back from another screen). */
    public final void rebuild() {
        if (root == null || getActivity() == null) return;
        if (scroll != null) restoreY = scroll.getScrollY();
        root.removeAllViews();
        scroll = null;
        build(root);
        restoreScroll();
    }

    /** Rebuilds the page from the top (another tab or filter was chosen). */
    protected final void rebuildFromTop() {
        scroll = null;
        restoreY = 0;
        rebuild();
    }

    /** Scrolls back once the content is tall enough (content loaded later calls this again). */
    private void restoreScroll() {
        final ScrollView sv = scroll;
        if (sv == null || restoreY <= 0) return;
        View content = sv.getChildAt(0);
        int max = content == null ? 0 : content.getHeight() - sv.getHeight();
        if (max < restoreY) return;
        final int y = restoreY;
        restoreY = 0;
        sv.post(() -> sv.scrollTo(0, y));
    }

    /** Builds the page into {@code root} (header, then {@link #scrollBody}). */
    protected abstract void build(LinearLayout root);

    protected Context ctx() {
        return requireContext();
    }

    protected MainActivity main() {
        return (MainActivity) requireActivity();
    }

    protected int dp(float v) {
        return Ui.dp(ctx(), v);
    }

    protected int col(int res) {
        return Ui.color(ctx(), res);
    }

    protected <R> void async(Ui.Task<R> task, Ui.Done<R> done) {
        Activity a = getActivity();
        if (a != null) Ui.run(a, task, r -> {
            if (isAdded()) {
                done.done(r);
                restoreScroll();
            }
        });
    }

    /** {@link #async} with a spinner in {@code parent} until the content is there (decrypting courses can take a while). */
    protected <R> void asyncLoading(LinearLayout parent, Ui.Task<R> task, Ui.Done<R> done) {
        final View spin = Ui.spinner(ctx());
        parent.addView(spin);
        Activity a = getActivity();
        if (a != null) Ui.run(a, task, r -> {
            if (isAdded()) {
                done.done(r);
                restoreScroll();
            }
        }, () -> parent.removeView(spin));
    }

    /** {@link #async} that disables {@code button} while it runs, so a second tap cannot start the work twice. */
    protected <R> void asyncBusy(final View button, Ui.Task<R> task, Ui.Done<R> done) {
        Activity a = getActivity();
        if (a == null) return;
        button.setEnabled(false);
        Ui.run(a, task, r -> {
            if (isAdded()) done.done(r);
        }, () -> button.setEnabled(true));
    }

    public interface ProgressTask<V> {
        V run(com.selfstudy.learningexplorer.data.Library.Progress progress) throws Exception;
    }

    /**
     * Runs a long operation (package import) behind a modal progress dialog. The
     * bar shows the copied share; once everything is copied it turns back to
     * "working" while the package is verified.
     */
    protected <V> void runWithProgress(String title, String message, final ProgressTask<V> task, final Ui.Done<V> done) {
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(16), dp(22), dp(8));
        box.addView(Ui.text(ctx(), T.t(message), 14, col(R.color.textPrimary), false));
        final ProgressBar bar = new ProgressBar(ctx(), null, android.R.attr.progressBarStyleHorizontal);
        bar.setIndeterminate(true);
        bar.setMax(1000);
        box.addView(bar, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 10, 0, 0));
        final AlertDialog dlg = new AlertDialog.Builder(ctx()).setTitle(T.t(title)).setView(box).setCancelable(false).show();
        final int[] shown = {-1};
        Ui.run(requireActivity(), () -> task.run((copied, total) -> {
            if (total <= 0) return;
            final int permille = (int) Math.min(1000, 1000 * copied / total);
            // One update per 0.1 % instead of one per 64 KB block.
            if (permille == shown[0]) return;
            shown[0] = permille;
            Ui.post(() -> {
                bar.setIndeterminate(permille >= 1000);
                bar.setProgress(permille);
            });
        }), r -> {
            if (isAdded()) done.done(r);
        }, () -> Ui.dismiss(dlg));
    }

    /* ---------------- header and body ---------------- */

    /** An app bar action: an icon with its description, as in the mockups (search, scan, export...). */
    protected static final class Action {
        final int icon;
        final String description;
        final View.OnClickListener click;

        Action(int icon, String description, View.OnClickListener click) {
            this.icon = icon;
            this.description = description;
            this.click = click;
        }
    }

    protected Action action(int icon, String description, View.OnClickListener click) {
        return new Action(icon, T.t(description), click);
    }

    /**
     * App bar of a page: a back arrow (to Home), the title, the page's actions
     * and the overflow menu (page items from {@link #menuItems()}, then
     * notifications, refresh and home). The dashboard shows its icon and the
     * notifications bell instead of the back arrow, as in the mockup.
     */
    protected View header(String title, int icon, Action... actions) {
        LinearLayout bar = new LinearLayout(ctx());
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundResource(R.drawable.bg_appbar);
        bar.setPadding(dp(4), dp(8), dp(4), dp(8));
        boolean dashboard = icon == R.drawable.ic_home;
        if (dashboard) {
            ImageView i = new ImageView(ctx());
            i.setImageResource(icon);
            Ui.tint(i, Color.WHITE);
            bar.addView(i, Ui.lpMargins(ctx(), dp(26), dp(26), 14, 0, 12, 0));
        } else bar.addView(iconButton(R.drawable.ic_arrow_left, Color.WHITE, T.t("Back"), v -> main().onBackPressed()));
        TextView t = Ui.text(ctx(), T.t(title), 22, Color.WHITE, true);
        t.setSingleLine(true);
        t.setEllipsize(TextUtils.TruncateAt.END);
        t.setPadding(dashboard ? 0 : dp(6), 0, 0, 0);
        bar.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        com.selfstudy.learningexplorer.data.Student me = store.student();
        if (me != null) {
            int score = store.score.current(me.id);
            View chip = com.selfstudy.learningexplorer.ui.ScoreChip.create(ctx(), me.id, score, store.score.isBlocked(me.id), v -> main().show("results", null));
            bar.addView(chip, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 4, 0, 2, 0));
        }
        for (Action a : actions) bar.addView(iconButton(a.icon, Color.WHITE, a.description, a.click));
        if (dashboard) bar.addView(iconButton(R.drawable.ic_bell, Color.WHITE, T.t("Notifications"), v -> notifications()));
        else {
            final ImageView more = iconButton(R.drawable.ic_more_vertical, Color.WHITE, T.t("More options"), null);
            more.setOnClickListener(v -> overflow(more));
            bar.addView(more);
        }
        return bar;
    }

    /** Page-specific overflow menu entries (English labels); handled by {@link #onMenuItem}. */
    protected String[] menuItems() {
        return new String[0];
    }

    /** Handles a page-specific overflow entry; returns false for the common ones. */
    protected boolean onMenuItem(String item) {
        return false;
    }

    private void overflow(View anchor) {
        final java.util.List<String> items = new java.util.ArrayList<>(java.util.Arrays.asList(menuItems()));
        items.add("Notifications");
        items.add("Refresh");
        items.add("Home");
        androidx.appcompat.widget.PopupMenu pm = new androidx.appcompat.widget.PopupMenu(ctx(), anchor);
        for (int i = 0; i < items.size(); i++) pm.getMenu().add(0, i, i, T.t(items.get(i)));
        pm.setOnMenuItemClickListener(mi -> {
            String id = items.get(mi.getItemId());
            if (onMenuItem(id)) return true;
            if ("Notifications".equals(id)) notifications();
            else if ("Refresh".equals(id)) rebuild();
            else if ("Home".equals(id)) main().show("home", null);
            return true;
        });
        pm.show();
    }

    /* ---------------- banner, tabs, settings rows (redesign) ---------------- */

    /** A white icon in a translucent rounded tile, the leading picture of a banner. */
    protected View bannerIcon(int icon) {
        FrameLayout f = new FrameLayout(ctx());
        f.setBackground(Ui.rounded(0x33FFFFFF, dp(16)));
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, Color.WHITE);
        f.addView(i, new FrameLayout.LayoutParams(dp(34), dp(34), Gravity.CENTER));
        f.setLayoutParams(new LinearLayout.LayoutParams(dp(60), dp(60)));
        return f;
    }

    /**
     * Gradient banner card under the app bar: leading picture, title,
     * subtitle and a large faded illustration icon on the right. Returns the
     * text column so callers can add more (a score, a chip).
     */
    protected LinearLayout banner(LinearLayout parent, View lead, String title, String subtitle, int art) {
        LinearLayout card = new LinearLayout(ctx());
        card.setOrientation(LinearLayout.HORIZONTAL);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setBackground(Ui.gradient(col(R.color.gradientStart), col(R.color.gradientEnd), dp(20)));
        card.setPadding(dp(16), dp(16), dp(12), dp(16));
        if (lead != null) card.addView(lead);
        LinearLayout texts = new LinearLayout(ctx());
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setPadding(lead != null ? dp(14) : 0, 0, dp(6), 0);
        TextView t = Ui.text(ctx(), title, 19, Color.WHITE, true);
        t.setMaxLines(2);
        t.setEllipsize(TextUtils.TruncateAt.END);
        texts.addView(t);
        if (subtitle != null && !subtitle.isEmpty()) {
            TextView st = Ui.text(ctx(), subtitle, 13, 0xFFDCE7FF, false);
            st.setMaxLines(2);
            st.setEllipsize(TextUtils.TruncateAt.END);
            texts.addView(st);
        }
        card.addView(texts, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (art != 0) {
            ImageView a = new ImageView(ctx());
            a.setImageResource(art);
            Ui.tint(a, Color.WHITE);
            a.setAlpha(0.3f);
            card.addView(a, new LinearLayout.LayoutParams(dp(52), dp(52)));
        }
        parent.addView(card, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 12));
        return texts;
    }

    public interface OnTab {
        void select(String id);
    }

    /**
     * Icon tabs (My Courses, Assessments, Results, License, Downloads): equal
     * columns with an icon over the label; the selected one is tinted with a
     * blue underline.
     */
    protected View tabs(String[][] items, int[] icons, String selected, OnTab listener) {
        LinearLayout row = new LinearLayout(ctx());
        row.setOrientation(LinearLayout.HORIZONTAL);
        for (int i = 0; i < items.length; i++) {
            final String id = items[i][0];
            boolean on = id.equals(selected);
            LinearLayout cell = new LinearLayout(ctx());
            cell.setOrientation(LinearLayout.VERTICAL);
            cell.setGravity(Gravity.CENTER_HORIZONTAL);
            cell.setPadding(dp(2), dp(10), dp(2), 0);
            if (on) cell.setBackground(Ui.roundedTop(col(R.color.tintBlue), dp(14)));
            ImageView ic = new ImageView(ctx());
            ic.setImageResource(icons[i]);
            Ui.tint(ic, col(on ? R.color.primary : R.color.textSecondary));
            cell.addView(ic, new LinearLayout.LayoutParams(dp(24), dp(24)));
            TextView l = Ui.text(ctx(), items[i][1], 12, col(on ? R.color.primary : R.color.textSecondary), on);
            // Two lines for every label, so the underlines line up when one label wraps.
            l.setLines(2);
            l.setEllipsize(TextUtils.TruncateAt.END);
            l.setGravity(Gravity.CENTER);
            l.setPadding(0, dp(3), 0, dp(4));
            cell.addView(l, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            View line = new View(ctx());
            line.setBackgroundColor(on ? col(R.color.primary) : col(R.color.divider));
            cell.addView(line, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, on ? dp(3) : dp(1)));
            cell.setContentDescription(items[i][1]);
            cell.setOnClickListener(v -> {
                if (!id.equals(selected)) listener.select(id);
            });
            row.addView(cell, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        }
        row.setBaselineAligned(false);
        row.setLayoutParams(Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 12));
        return row;
    }

    /** A settings group: a card with a coloured icon and title, rows added with {@link #settingRow} and {@link #switchRow}. */
    protected LinearLayout group(LinearLayout parent, String title, int icon) {
        LinearLayout c = new LinearLayout(ctx());
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackgroundResource(R.drawable.bg_card);
        c.setPadding(dp(16), dp(10), dp(14), dp(6));
        LinearLayout h = new LinearLayout(ctx());
        h.setGravity(Gravity.CENTER_VERTICAL);
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, col(R.color.primary));
        h.addView(i, Ui.lpMargins(ctx(), dp(22), dp(22), 0, 0, 10, 0));
        h.addView(Ui.text(ctx(), T.t(title), 18, col(R.color.textPrimary), true));
        h.setPadding(0, dp(4), 0, dp(6));
        c.addView(h);
        parent.addView(c, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        return c;
    }

    private LinearLayout rowBase(LinearLayout group, int icon, String label) {
        if (group.getChildCount() > 1) divider(group);
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setMinimumHeight(dp(50));
        r.setPadding(0, dp(6), 0, dp(6));
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, col(R.color.textPrimary));
        r.addView(i, Ui.lpMargins(ctx(), dp(22), dp(22), 2, 0, 16, 0));
        TextView l = Ui.text(ctx(), T.t(label), 15, col(R.color.textPrimary), true);
        r.addView(l, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        group.addView(r);
        return r;
    }

    /** A settings row: icon, label, value on the right and a chevron when it can be tapped. Returns the value view. */
    protected TextView settingRow(LinearLayout group, int icon, String label, String value, View.OnClickListener click) {
        LinearLayout r = rowBase(group, icon, label);
        TextView v = Ui.text(ctx(), value == null ? "" : value, 14, col(R.color.textSecondary), false);
        v.setGravity(Gravity.END);
        v.setMaxLines(2);
        v.setEllipsize(TextUtils.TruncateAt.END);
        v.setPadding(dp(8), 0, dp(4), 0);
        r.addView(v, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.8f));
        if (click != null) {
            ImageView ch = new ImageView(ctx());
            ch.setImageResource(R.drawable.ic_chevron_right);
            Ui.tint(ch, col(R.color.primary));
            r.addView(ch, new LinearLayout.LayoutParams(dp(20), dp(20)));
            r.setOnClickListener(click);
            r.setBackgroundResource(android.R.drawable.list_selector_background);
        }
        return v;
    }

    public interface OnToggle {
        void set(boolean on);
    }

    /** A settings row with a switch. */
    protected androidx.appcompat.widget.SwitchCompat switchRow(LinearLayout group, int icon, String label, boolean on, OnToggle listener) {
        LinearLayout r = rowBase(group, icon, label);
        androidx.appcompat.widget.SwitchCompat sw = new androidx.appcompat.widget.SwitchCompat(ctx());
        sw.setChecked(on);
        sw.setContentDescription(T.t(label));
        sw.setOnCheckedChangeListener((x, checked) -> listener.set(checked));
        r.addView(sw);
        r.setOnClickListener(v -> sw.toggle());
        return sw;
    }

    /** A soft (tinted) button as in the mockups' secondary actions ("Import .pau Package", "View Course"). */
    protected MaterialButton softButton(LinearLayout parent, String text, int icon, View.OnClickListener l) {
        MaterialButton b = button(null, text, icon, true, l);
        b.setTextSize(14);
        b.setBackgroundTintList(android.content.res.ColorStateList.valueOf(col(R.color.tintBlue)));
        b.setTextColor(col(R.color.primary));
        b.setIconTint(android.content.res.ColorStateList.valueOf(col(R.color.primary)));
        flat(b);
        if (parent != null) parent.addView(b, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 4, 0, 4));
        return b;
    }

    /** Removes the raised look of a Material button (no shadow), for soft buttons. */
    protected static void flat(MaterialButton b) {
        androidx.core.view.ViewCompat.setElevation(b, 0);
        if (android.os.Build.VERSION.SDK_INT >= 21) b.setStateListAnimator(null);
    }

    /** True on phones in portrait (less than 600dp wide): side-by-side cards are stacked. */
    protected boolean narrow() {
        return getResources().getConfiguration().screenWidthDp < 600;
    }

    /** Buttons in a row with equal widths. */
    protected LinearLayout buttonRow(LinearLayout parent, View... buttons) {
        LinearLayout r = new LinearLayout(ctx());
        r.setOrientation(LinearLayout.HORIZONTAL);
        for (int i = 0; i < buttons.length; i++) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
            if (i > 0) lp.leftMargin = dp(8);
            r.addView(buttons[i], lp);
        }
        parent.addView(r, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 4, 0, 4));
        return r;
    }

    /** A centred stat tile: icon and big value, label below (Results & Reports). */
    protected View tile(int icon, int colorRes, int tintRes, String value, String label) {
        LinearLayout c = new LinearLayout(ctx());
        c.setOrientation(LinearLayout.VERTICAL);
        c.setGravity(Gravity.CENTER);
        c.setBackground(Ui.rounded(col(tintRes), dp(16)));
        c.setPadding(dp(6), dp(12), dp(6), dp(12));
        LinearLayout top = new LinearLayout(ctx());
        top.setGravity(Gravity.CENTER);
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, col(colorRes));
        top.addView(i, new LinearLayout.LayoutParams(dp(26), dp(26)));
        TextView v = Ui.text(ctx(), value, 26, col(colorRes), true);
        v.setPadding(dp(6), 0, 0, 0);
        top.addView(v);
        c.addView(top);
        TextView l = Ui.text(ctx(), T.t(label), 13, col(colorRes), false);
        l.setGravity(Gravity.CENTER);
        l.setMaxLines(2);
        c.addView(l);
        return c;
    }

    /** A status chip with a leading icon (Completed, In Progress, Expired...). */
    protected TextView chip(String text, int icon, int colorRes, int tintRes) {
        TextView b = badge(text, colorRes, tintRes);
        b.setTextSize(13);
        b.setPadding(dp(10), dp(4), dp(11), dp(4));
        b.setGravity(Gravity.CENTER_VERTICAL);
        if (icon != 0) {
            android.graphics.drawable.Drawable d = androidx.core.content.ContextCompat.getDrawable(ctx(), icon);
            if (d != null) {
                d = d.mutate();
                d.setBounds(0, 0, dp(15), dp(15));
                d.setColorFilter(col(colorRes), android.graphics.PorterDuff.Mode.SRC_IN);
                b.setCompoundDrawables(d, null, null, null);
                b.setCompoundDrawablePadding(dp(5));
            }
        }
        return b;
    }

    /** A card title row: icon, title and an optional link on the right ("View All"). */
    protected LinearLayout cardTitle(LinearLayout card, String title, int icon, String link, View.OnClickListener click) {
        LinearLayout h = new LinearLayout(ctx());
        h.setGravity(Gravity.CENTER_VERTICAL);
        if (icon != 0) {
            ImageView i = new ImageView(ctx());
            i.setImageResource(icon);
            Ui.tint(i, col(R.color.primary));
            h.addView(i, Ui.lpMargins(ctx(), dp(22), dp(22), 0, 0, 10, 0));
        }
        h.addView(Ui.text(ctx(), T.t(title), 18, col(R.color.textPrimary), true), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (link != null) {
            TextView l = Ui.text(ctx(), T.t(link) + "  ›", 15, col(R.color.primary), true);
            l.setPadding(dp(8), dp(6), 0, dp(6));
            l.setOnClickListener(click);
            h.addView(l);
        }
        card.addView(h, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 8));
        return h;
    }

    protected ImageView iconButton(int icon, int color, String description, View.OnClickListener l) {
        ImageView b = new ImageView(ctx());
        b.setImageResource(icon);
        Ui.tint(b, color);
        b.setPadding(dp(10), dp(10), dp(10), dp(10));
        b.setContentDescription(description);
        b.setBackgroundResource(android.R.drawable.list_selector_background);
        b.setOnClickListener(l);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(46), dp(46)));
        return b;
    }

    /** A scrolling body below the header; returns its content column. */
    protected LinearLayout scrollBody(LinearLayout root) {
        ScrollView sv = new ScrollView(ctx());
        sv.setFillViewport(true);
        scroll = sv;
        FrameLayout frame = new FrameLayout(ctx());
        body = new LinearLayout(ctx());
        body.setOrientation(LinearLayout.VERTICAL);
        int p = (int) getResources().getDimension(R.dimen.page_padding);
        body.setPadding(p, p, p, p + dp(8));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL);
        frame.addView(body, lp);
        sv.addView(frame);
        // Return to the previous position as soon as the content is laid out tall enough; the student scrolling cancels it.
        frame.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            if (sv == scroll) restoreScroll();
        });
        sv.setOnTouchListener((v, e) -> {
            restoreY = 0;
            return false;
        });
        root.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        return body;
    }

    /* ---------------- building blocks ---------------- */

    protected LinearLayout card(LinearLayout parent, String title, int icon) {
        LinearLayout c = new LinearLayout(ctx());
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackgroundResource(R.drawable.bg_card);
        c.setPadding(dp(16), dp(14), dp(16), dp(14));
        if (title != null) {
            LinearLayout h = new LinearLayout(ctx());
            h.setGravity(Gravity.CENTER_VERTICAL);
            if (icon != 0) {
                ImageView i = new ImageView(ctx());
                i.setImageResource(icon);
                Ui.tint(i, col(R.color.primary));
                h.addView(i, Ui.lpMargins(ctx(), dp(22), dp(22), 0, 0, 10, 0));
            }
            h.addView(Ui.text(ctx(), T.t(title), 18, col(R.color.textPrimary), true));
            c.addView(h, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 8));
        }
        parent.addView(c, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        return c;
    }

    protected TextView sectionTitle(LinearLayout parent, String text) {
        TextView t = Ui.text(ctx(), T.t(text), 20, col(R.color.textPrimary), true);
        parent.addView(t, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 2, 4, 0, 10));
        return t;
    }

    /** A grid of equal columns; add cells with {@link #cell}. */
    protected LinearLayout[] grid(LinearLayout parent, int cells, int columns) {
        int rows = (cells + columns - 1) / columns;
        LinearLayout[] out = new LinearLayout[rows];
        for (int r = 0; r < rows; r++) {
            LinearLayout row = new LinearLayout(ctx());
            row.setOrientation(LinearLayout.HORIZONTAL);
            parent.addView(row, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 12));
            out[r] = row;
        }
        return out;
    }

    protected void cell(LinearLayout[] grid, int index, int columns, View v) {
        LinearLayout row = grid[index / columns];
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1);
        if (index % columns > 0) lp.leftMargin = dp(12);
        row.addView(v, lp);
    }

    protected void fillGrid(LinearLayout[] grid, int cells, int columns) {
        for (int i = cells; i < grid.length * columns; i++) cell(grid, i, columns, new View(ctx()));
    }

    protected int columns(int res) {
        return getResources().getInteger(res);
    }

    /** Stat tile: coloured icon, label and big value (Dashboard overview). */
    protected View stat(int icon, int colorRes, int tintRes, String label, String value) {
        LinearLayout c = new LinearLayout(ctx());
        c.setOrientation(LinearLayout.HORIZONTAL);
        c.setGravity(Gravity.CENTER_VERTICAL);
        c.setBackground(Ui.rounded(col(tintRes), dp(16)));
        c.setPadding(dp(14), dp(14), dp(12), dp(14));
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, col(colorRes));
        c.addView(i, new LinearLayout.LayoutParams(dp(36), dp(36)));
        LinearLayout t = new LinearLayout(ctx());
        t.setOrientation(LinearLayout.VERTICAL);
        t.setPadding(dp(12), 0, 0, 0);
        TextView l = Ui.text(ctx(), T.t(label), 15, col(R.color.textPrimary), true);
        l.setSingleLine(true);
        l.setEllipsize(TextUtils.TruncateAt.END);
        t.addView(l);
        t.addView(Ui.text(ctx(), value, 26, col(R.color.textPrimary), true));
        c.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        return c;
    }

    /** List row: icon in a tinted square, title, subtitle, optional trailing text and chevron. */
    protected LinearLayout row(LinearLayout parent, int icon, int colorRes, int tintRes, String title, String subtitle, String trailing, View.OnClickListener click) {
        LinearLayout r = new LinearLayout(ctx());
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, dp(10), 0, dp(10));
        if (icon != 0) {
            FrameLayout box = new FrameLayout(ctx());
            box.setBackground(Ui.rounded(col(tintRes), dp(12)));
            ImageView i = new ImageView(ctx());
            i.setImageResource(icon);
            Ui.tint(i, col(colorRes));
            box.addView(i, new FrameLayout.LayoutParams(dp(24), dp(24), Gravity.CENTER));
            r.addView(box, new LinearLayout.LayoutParams(dp(44), dp(44)));
        }
        LinearLayout t = new LinearLayout(ctx());
        t.setOrientation(LinearLayout.VERTICAL);
        t.setPadding(icon != 0 ? dp(14) : 0, 0, dp(6), 0);
        TextView tt = Ui.text(ctx(), title, 16, col(R.color.textPrimary), true);
        tt.setMaxLines(2);
        tt.setEllipsize(TextUtils.TruncateAt.END);
        t.addView(tt);
        if (subtitle != null && !subtitle.isEmpty()) {
            TextView st = Ui.text(ctx(), subtitle, 14, col(R.color.textSecondary), false);
            st.setMaxLines(3);
            st.setEllipsize(TextUtils.TruncateAt.END);
            t.addView(st);
        }
        r.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (trailing != null) r.addView(Ui.text(ctx(), trailing, 13, col(R.color.textSecondary), false));
        if (click != null) {
            ImageView ch = new ImageView(ctx());
            ch.setImageResource(R.drawable.ic_chevron_right);
            Ui.tint(ch, col(R.color.textPrimary));
            r.addView(ch, new LinearLayout.LayoutParams(dp(22), dp(22)));
            r.setOnClickListener(click);
            r.setBackgroundResource(android.R.drawable.list_selector_background);
        }
        parent.addView(r);
        return r;
    }

    protected void divider(LinearLayout parent) {
        View d = new View(ctx());
        d.setBackgroundColor(col(R.color.divider));
        parent.addView(d, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1));
    }

    protected MaterialButton button(LinearLayout parent, String text, int icon, boolean primary, View.OnClickListener l) {
        MaterialButton b = primary ? new MaterialButton(ctx()) : new MaterialButton(ctx(), null, R.attr.leOutlinedButtonStyle);
        b.setText(T.t(text));
        b.setAllCaps(false);
        b.setCornerRadius(dp(12));
        if (icon != 0) {
            b.setIconResource(icon);
            b.setIconGravity(MaterialButton.ICON_GRAVITY_TEXT_START);
        }
        b.setOnClickListener(l);
        b.setSingleLine(true);
        b.setEllipsize(TextUtils.TruncateAt.END);
        b.setIconPadding(dp(6));
        // Material's wide letter spacing makes labels too long for phone widths.
        if (android.os.Build.VERSION.SDK_INT >= 21) b.setLetterSpacing(0f);
        b.setPadding(dp(14), b.getPaddingTop(), dp(14), b.getPaddingBottom());
        if (parent != null) parent.addView(b, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 4, 0, 4));
        return b;
    }

    protected ProgressBar progress(LinearLayout parent, int percent) {
        ProgressBar p = new ProgressBar(ctx(), null, android.R.attr.progressBarStyleHorizontal);
        p.setMax(100);
        p.setProgress(Math.max(0, Math.min(100, percent)));
        p.setProgressDrawable(getResources().getDrawable(R.drawable.progress_blue));
        if (parent != null) parent.addView(p, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(12)));
        return p;
    }

    protected void empty(LinearLayout parent, int icon, String title, String text) {
        LinearLayout e = new LinearLayout(ctx());
        e.setOrientation(LinearLayout.VERTICAL);
        e.setGravity(Gravity.CENTER_HORIZONTAL);
        e.setPadding(dp(16), dp(28), dp(16), dp(28));
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, col(R.color.textSecondary));
        e.addView(i, new LinearLayout.LayoutParams(dp(44), dp(44)));
        TextView t = Ui.text(ctx(), T.t(title), 17, col(R.color.textPrimary), true);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(10), 0, dp(4));
        e.addView(t);
        if (text != null) {
            TextView s = Ui.text(ctx(), T.t(text), 14, col(R.color.textSecondary), false);
            s.setGravity(Gravity.CENTER);
            e.addView(s);
        }
        parent.addView(e);
    }

    /** Small coloured pill (status badges). */
    protected TextView badge(String text, int colorRes, int tintRes) {
        TextView b = Ui.text(ctx(), text, 12, col(colorRes), true);
        b.setBackground(Ui.rounded(col(tintRes), dp(10)));
        b.setPadding(dp(9), dp(3), dp(9), dp(3));
        return b;
    }

    protected TextView licenseBadge(String state) {
        if (LicenseToken.ACTIVE.equals(state)) return badge(T.t("Authorized"), R.color.green, R.color.tintGreen);
        if ("untrusted".equals(state)) return badge(T.t("Publisher not trusted"), R.color.amber, R.color.tintAmber);
        if ("none".equals(state)) return badge(T.t("Not licensed"), R.color.amber, R.color.tintAmber);
        if (LicenseToken.EXPIRED.equals(state)) return badge(T.t("Expired"), R.color.red, R.color.tintRed);
        if (Licenses.REVOKED.equals(state)) return badge(T.t("Revoked"), R.color.red, R.color.tintRed);
        if (Licenses.DEACTIVATED.equals(state)) return badge(T.t("Deactivated"), R.color.red, R.color.tintRed);
        return badge(T.t("Invalid"), R.color.red, R.color.tintRed);
    }

    /** Key-value line for information cards. */
    protected void kv(LinearLayout parent, String key, String value) {
        LinearLayout r = new LinearLayout(ctx());
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setPadding(0, dp(5), 0, dp(5));
        TextView k = Ui.text(ctx(), T.t(key), 14, col(R.color.textSecondary), false);
        r.addView(k, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.42f));
        TextView v = Ui.text(ctx(), value == null ? "-" : value, 14, col(R.color.textPrimary), false);
        v.setTextIsSelectable(true);
        r.addView(v, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.58f));
        parent.addView(r);
    }

    /* ---------------- notifications (bell) ---------------- */

    protected void notifications() {
        async(() -> {
            StringBuilder b = new StringBuilder();
            List<Licenses.Info> lic = store.licenses.list();
            for (Licenses.Info i : lic)
                if (!LicenseToken.ACTIVE.equals(i.state)) b.append("⚠ ").append(i.courseTitle).append(": ").append(T.t(i.reason)).append("\n\n");
            if (lic.isEmpty() && !store.library.packages().isEmpty()) b.append("⚠ ").append(T.t("No license activated yet")).append("\n\n");
            long pending = store.outbox.pending();
            b.append(T.t("{n} changes are waiting to be exported to a synchronization file (Settings › Synchronization).", "n", pending)).append("\n\n");
            for (ContentValues a : store.reports.activities(6))
                b.append("• ").append(activityTitle(a.getAsString("title"))).append(" — ").append(Ui.relative(a.getAsString("at"))).append("\n");
            return b.toString();
        }, text -> new AlertDialog.Builder(ctx()).setTitle(T.t("Notifications")).setMessage(text).setPositiveButton(T.t("OK"), null).show());
    }

    /** Activity titles are stored in English with an optional ": detail" part. */
    protected static String activityTitle(String title) {
        int i = title.indexOf(": ");
        return i > 0 ? T.t(title.substring(0, i)) + ": " + title.substring(i + 2) : T.t(title);
    }

    protected static void requireAuthorized(Licenses.Info i) throws UserException {
        if (i == null || !LicenseToken.ACTIVE.equals(i.state)) throw new UserException(i == null ? "No license is activated for this course on this device." : i.reason);
    }

    /* ---------------- learning lock (score 0 or less) ---------------- */

    private static final int REQ_SCORE_SCAN = 71;
    private static final int REQ_SCORE_IMAGE = 72;
    private EditText scoreCodeInput;

    /**
     * While the signed-in student's learning score is 0 or less, shows the lock
     * panel (device ID and its QR code for the administrator, then the score
     * code) in {@code b} and returns true; the page shows nothing else.
     */
    protected boolean scoreLock(LinearLayout b) {
        Student me = store.student();
        if (me == null || !store.score.isBlocked(me.id)) return false;
        final boolean cracked = store.integrity.cracked();
        if (cracked) {
            banner(b, bannerIcon(R.drawable.ic_lock), T.t("This device is locked"),
                T.t("Learning Explorer on this device was modified to open courses without a real license. The study history of every student was reset and learning is locked. Your teacher sees this in your results file."), R.drawable.ic_lock);
            LinearLayout why = card(b, "Why it was locked", R.drawable.ic_alert_triangle);
            for (String r : store.integrity.state().reasons) why.addView(Ui.text(ctx(), "• " + T.t(r), 13, col(R.color.red), false));
        } else
            banner(b, bannerIcon(R.drawable.ic_lock), T.t("Learning is locked"), T.t("Your learning score is {s} points. You need more than 0 points to study.", "s", store.score.current(me.id)), R.drawable.ic_lock);
        LinearLayout give = card(b, cracked ? "1. Give this device ID to the license administrator" : "1. Give this device ID to your teacher", R.drawable.ic_smartphone);
        ImageView qr = new ImageView(ctx());
        qr.setImageBitmap(Qr.encode(store.displayDeviceId(), dp(220), true));
        give.addView(qr, Ui.lpMargins(ctx(), dp(220), dp(220), 0, 6, 0, 6));
        ((LinearLayout.LayoutParams) qr.getLayoutParams()).gravity = Gravity.CENTER_HORIZONTAL;
        TextView id = Ui.text(ctx(), store.displayDeviceId(), 22, col(R.color.primary), true);
        id.setTypeface(android.graphics.Typeface.MONOSPACE);
        id.setGravity(Gravity.CENTER);
        id.setTextIsSelectable(true);
        give.addView(id);
        give.addView(Ui.text(ctx(), cracked ? T.t("Show this QR code or send this device ID to the license administrator. Only an unlock code from the QR License Number Generator opens this device again.")
            : T.t("Show this QR code or send this device ID and your username ({u}) to your teacher or the license administrator. They create a score code that adds points.", "u", me.username), 13, col(R.color.textSecondary), false));
        LinearLayout enter = card(b, cracked ? "2. Enter the unlock code" : "2. Enter the score code", R.drawable.ic_qr_code);
        buttonRow(enter, button(null, "Scan with camera", R.drawable.ic_scan, false, v -> startActivityForResult(new Intent(ctx(), ScanActivity.class), REQ_SCORE_SCAN)),
            button(null, "Open QR image", R.drawable.ic_image, false, v -> {
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE);
                startActivityForResult(Intent.createChooser(i, T.t("Open QR image")), REQ_SCORE_IMAGE);
            }));
        scoreCodeInput = new EditText(ctx());
        scoreCodeInput.setHint(T.t("...or paste the score code (SLSPS2....)"));
        scoreCodeInput.setTypeface(android.graphics.Typeface.MONOSPACE);
        scoreCodeInput.setTextSize(13);
        scoreCodeInput.setMinLines(3);
        enter.addView(scoreCodeInput, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        final EditText input = scoreCodeInput;
        button(enter, cracked ? "Unlock this device" : "Add points and unlock", R.drawable.ic_key_round, true, v -> redeemScoreCode(v, input.getText().toString()));
        return true;
    }

    private void redeemScoreCode(View button, String text) {
        final boolean wasCracked = store.integrity.cracked();
        asyncBusy(button, () -> store.score.redeem(text), added -> {
            Student me = store.student();
            if (wasCracked && !store.integrity.cracked()) Ui.toast(ctx(), T.t("This device is unlocked. Your study history is restored and {n} points were added. Your learning score is now {s}.", "n", added, "s", me == null ? 0 : store.score.current(me.id)));
            else Ui.toast(ctx(), T.t("{n} points added. Your learning score is now {s}.", "n", added, "s", me == null ? 0 : store.score.current(me.id)));
            rebuildFromTop();
        });
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != Activity.RESULT_OK || data == null) return;
        if (requestCode == REQ_SCORE_SCAN) {
            String text = data.getStringExtra(ScanActivity.EXTRA_TEXT);
            if (text != null && scoreCodeInput != null) {
                scoreCodeInput.setText(text);
                redeemScoreCode(scoreCodeInput, text);
            }
        } else if (requestCode == REQ_SCORE_IMAGE && data.getData() != null) {
            final android.net.Uri uri = data.getData();
            async(() -> {
                android.graphics.Bitmap bmp;
                try (java.io.InputStream in = ctx().getContentResolver().openInputStream(uri)) {
                    bmp = android.graphics.BitmapFactory.decodeStream(in);
                }
                if (bmp == null) throw new UserException("The image could not be opened.");
                String text = Qr.fromBitmap(bmp);
                if (text == null) throw new UserException("No QR code was found in the image.");
                return text;
            }, text -> {
                if (scoreCodeInput != null) scoreCodeInput.setText(text);
            });
        }
    }
}
