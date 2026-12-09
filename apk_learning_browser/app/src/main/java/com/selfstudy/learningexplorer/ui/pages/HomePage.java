package com.selfstudy.learningexplorer.ui.pages;

import android.content.Intent;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.data.Reports;
import com.selfstudy.learningexplorer.ui.ReaderActivity;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

/** Home (mockup 1): program header with illustration and the eight feature tiles. */
public final class HomePage extends Page {
    private static final Object[][] TILES = {
        {"My Courses", R.drawable.ic_book_open, R.color.blue, R.color.tintBlue, "courses"},
        {"Continue Learning", R.drawable.ic_play, R.color.purple, R.color.tintPurple, "continue"},
        {"Assessments", R.drawable.ic_clipboard_check, R.color.blue, R.color.tintBlue, "assessments"},
        {"Results & Reports", R.drawable.ic_bar_chart_3, R.color.green, R.color.tintGreen, "results"},
        {"License (QR)", R.drawable.ic_qr_code, R.color.purple, R.color.tintBlue, "license"},
        {"Downloads", R.drawable.ic_download, R.color.blue, R.color.tintBlue, "downloads"},
        {"Settings", R.drawable.ic_settings, R.color.blue, R.color.tintBlue, "settings"},
        {"About", R.drawable.ic_info, R.color.blue, R.color.tintBlue, "about"}
    };

    @Override
    protected void build(LinearLayout root) {
        ScrollView sv = new ScrollView(ctx());
        sv.setFillViewport(true);
        LinearLayout page = new LinearLayout(ctx());
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundResource(R.drawable.bg_gradient);
        sv.addView(page);
        root.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Header: menu, centred program titles, bell; illustration below.
        FrameLayout head = new FrameLayout(ctx());
        LinearLayout bar = new LinearLayout(ctx());
        bar.setPadding(dp(8), dp(10), dp(8), 0);
        bar.addView(iconButton(R.drawable.ic_menu, Color.WHITE, T.t("Menu"), v -> main().openDrawer()));
        bar.addView(new View(ctx()), new LinearLayout.LayoutParams(0, 1, 1));
        bar.addView(iconButton(R.drawable.ic_bell, Color.WHITE, T.t("Notifications"), v -> notifications()));
        head.addView(bar, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout titles = new LinearLayout(ctx());
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setGravity(Gravity.CENTER_HORIZONTAL);
        titles.setPadding(dp(16), dp(18), dp(16), 0);
        ImageView cap = new ImageView(ctx());
        cap.setImageResource(R.drawable.ic_cap_white);
        titles.addView(cap, new LinearLayout.LayoutParams(dp(60), dp(60)));
        TextView prog = Ui.text(ctx(), T.t("Self-Learning Support Program"), 17, Color.WHITE, true);
        prog.setGravity(Gravity.CENTER);
        titles.addView(prog, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 0));
        TextView name = Ui.text(ctx(), "Learning Explorer", 30, Color.WHITE, true);
        name.setGravity(Gravity.CENTER);
        titles.addView(name);
        TextView ed = Ui.text(ctx(), T.t("Android Edition"), 16, 0xFFE3ECFF, false);
        ed.setGravity(Gravity.CENTER);
        titles.addView(ed);
        ImageView art = new ImageView(ctx());
        art.setImageResource(R.drawable.illustration_home);
        art.setScaleType(ImageView.ScaleType.FIT_XY);
        art.setAdjustViewBounds(true);
        titles.addView(art, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, dp(120), -16, 4, -16, 0));
        head.addView(titles);
        page.addView(head);

        // Tile sheet.
        LinearLayout sheet = new LinearLayout(ctx());
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setBackgroundResource(R.drawable.bg_sheet);
        int p = (int) getResources().getDimension(R.dimen.page_padding);
        sheet.setPadding(p, dp(20), p, dp(20));
        page.addView(sheet, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        int columns = columns(R.integer.tile_columns);
        LinearLayout[] grid = grid(sheet, TILES.length, columns);
        for (int i = 0; i < TILES.length; i++) {
            final Object[] t = TILES[i];
            cell(grid, i, columns, tile((String) t[0], (Integer) t[1], (Integer) t[2], (Integer) t[3], v -> open((String) t[4])));
        }
    }

    private View tile(String label, int icon, int colorRes, int tintRes, View.OnClickListener click) {
        LinearLayout c = new LinearLayout(ctx());
        c.setOrientation(LinearLayout.VERTICAL);
        c.setGravity(Gravity.CENTER);
        c.setBackground(Ui.rounded(col(tintRes), dp(18)));
        c.setPadding(dp(8), dp(18), dp(8), dp(16));
        c.setMinimumHeight(dp(116));
        ImageView i = new ImageView(ctx());
        i.setImageResource(icon);
        Ui.tint(i, col(colorRes));
        c.addView(i, new LinearLayout.LayoutParams(dp(42), dp(42)));
        TextView t = Ui.text(ctx(), T.t(label), 17, col(R.color.textPrimary), true);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(10), 0, 0);
        c.addView(t);
        c.setOnClickListener(click);
        c.setClickable(true);
        return c;
    }

    private void open(String id) {
        if (!"continue".equals(id)) {
            main().show(id, null);
            return;
        }
        // Continue where the student stopped, or choose a course.
        async(() -> store.reports.dashboard(), d -> {
            Reports.CourseSummary c = d.continueCourse;
            if (c == null || !"active".equals(c.license)) {
                main().show("learning", null);
                return;
            }
            if (c.lastSectionId != null) startActivity(new Intent(ctx(), ReaderActivity.class).putExtra(ReaderActivity.EXTRA_COURSE, c.courseId).putExtra(ReaderActivity.EXTRA_SECTION, c.lastSectionId));
            else {
                android.os.Bundle b = new android.os.Bundle();
                b.putString(LearningPage.ARG_COURSE, c.courseId);
                main().show("learning", b);
            }
        });
    }
}
