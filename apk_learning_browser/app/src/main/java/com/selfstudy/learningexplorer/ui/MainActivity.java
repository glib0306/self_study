package com.selfstudy.learningexplorer.ui;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.GravityCompat;
import androidx.drawerlayout.widget.DrawerLayout;
import androidx.fragment.app.Fragment;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.data.Store;
import com.selfstudy.learningexplorer.data.Student;
import com.selfstudy.learningexplorer.ui.pages.AboutPage;
import com.selfstudy.learningexplorer.ui.pages.AssessmentsPage;
import com.selfstudy.learningexplorer.ui.pages.CoursesPage;
import com.selfstudy.learningexplorer.ui.pages.DashboardPage;
import com.selfstudy.learningexplorer.ui.pages.DownloadsPage;
import com.selfstudy.learningexplorer.ui.pages.HomePage;
import com.selfstudy.learningexplorer.ui.pages.LearningPage;
import com.selfstudy.learningexplorer.ui.pages.LicensePage;
import com.selfstudy.learningexplorer.ui.pages.ResultsPage;
import com.selfstudy.learningexplorer.ui.pages.SettingsPage;

/**
 * The signed-in shell (mobile dashboard, SRS 9): pages in the middle, the
 * bottom bar (Home, Courses, Learning, Assessments, More) and the side drawer
 * with every page, as in the mockups.
 */
public final class MainActivity extends AppCompatActivity {
    public static final String EXTRA_ENROLL_FACE = "enrollFace";
    public static final String EXTRA_PAGE = "page";
    private static final int REQ_ENROLL = 3;

    private static final String[][] DRAWER = {
        {"dashboard", "Dashboard"}, {"courses", "My Courses"}, {"learning", "Learning"}, {"assessments", "Assessments"},
        {"results", "Results & Reports"}, {"license", "License (QR)"}, {"downloads", "Downloads"}, {"settings", "Settings"}, {"about", "About"}
    };
    private static final int[] DRAWER_ICONS = {
        R.drawable.ic_home, R.drawable.ic_book_open, R.drawable.ic_play_circle, R.drawable.ic_clipboard_check, R.drawable.ic_bar_chart_3,
        R.drawable.ic_qr_code, R.drawable.ic_download, R.drawable.ic_settings, R.drawable.ic_info
    };

    private Store store;
    private DrawerLayout drawerLayout;
    private LinearLayout bottom;
    private static final String[][] BOTTOM = {{"home", "Home"}, {"courses", "Courses"}, {"learning", "Learning"}, {"assessments", "Assessments"}, {"more", "More"}};
    private static final int[] BOTTOM_ICONS = {R.drawable.ic_home, R.drawable.ic_book_open, R.drawable.ic_monitor_play, R.drawable.ic_clipboard_check, R.drawable.ic_grip};
    private String page = "home";

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = Store.get(this);
        if (store.student() == null) {
            // Process was restarted: sign in again.
            startActivity(new Intent(this, LoginActivity.class));
            finish();
            return;
        }
        View root = Ui.inflate(this, R.layout.activity_main, null);
        setContentView(root);
        drawerLayout = findViewById(R.id.drawerLayout);
        bottom = findViewById(R.id.bottomNav);
        if (saved != null) page = saved.getString(EXTRA_PAGE, "home");
        // After the page is known, so the drawer and the bottom bar highlight the right entry after a rotation.
        renderDrawer();
        renderBottom();
        if (saved == null) {
            String p = getIntent().getStringExtra(EXTRA_PAGE);
            show(p == null ? "home" : p, null);
        }
        if (saved == null && getIntent().getBooleanExtra(EXTRA_ENROLL_FACE, false))
            startActivityForResult(new Intent(this, FaceActivity.class).putExtra(FaceActivity.EXTRA_MODE, FaceActivity.MODE_ENROLL), REQ_ENROLL);
        // Only on the first start: a recreated activity (rotation) gets the original intent again and would import twice.
        if (saved == null) handleOpenFile(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleOpenFile(intent);
    }

    /** A .pau file opened from another app ("Open with Learning Explorer"). */
    private void handleOpenFile(Intent intent) {
        Uri uri = intent == null ? null : intent.getData();
        if (uri == null) return;
        intent.setData(null);
        Bundle b = new Bundle();
        b.putString(CoursesPage.ARG_IMPORT_URI, uri.toString());
        show("courses", b);
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(EXTRA_PAGE, page);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (store.student() == null) {
            startActivity(new Intent(this, LoginActivity.class));
            finish();
            return;
        }
        renderDrawerHeader();
    }

    private void renderDrawerHeader() {
        Student s = store.student();
        if (s == null) return;
        ((TextView) findViewById(R.id.drawerAvatar)).setText(s.initials());
        ((TextView) findViewById(R.id.drawerName)).setText(s.displayName);
    }

    private void renderDrawer() {
        renderDrawerHeader();
        LinearLayout items = findViewById(R.id.drawerItems);
        items.removeAllViews();
        for (int i = 0; i < DRAWER.length; i++) {
            final String id = DRAWER[i][0];
            boolean active = id.equals(page) || ("dashboard".equals(id) && "home".equals(page));
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(Ui.dp(this, 20), Ui.dp(this, 13), Ui.dp(this, 16), Ui.dp(this, 13));
            if (active) row.setBackground(Ui.rounded(Ui.color(this, R.color.tintBlue), Ui.dp(this, 12)));
            ImageView icon = new ImageView(this);
            icon.setImageResource(DRAWER_ICONS[i]);
            Ui.tint(icon, Ui.color(this, active ? R.color.primary : R.color.textPrimary));
            row.addView(icon, new LinearLayout.LayoutParams(Ui.dp(this, 26), Ui.dp(this, 26)));
            TextView label = Ui.text(this, T.t(DRAWER[i][1]), 16, Ui.color(this, active ? R.color.primary : R.color.textPrimary), active);
            label.setPadding(Ui.dp(this, 22), 0, 0, 0);
            row.addView(label);
            row.setOnClickListener(v -> {
                drawerLayout.closeDrawers();
                show(id, null);
            });
            items.addView(row, Ui.lpMargins(this, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT, 12, 2, 12, 2));
        }
    }

    public void openDrawer() {
        drawerLayout.openDrawer(GravityCompat.START);
    }

    /** The bottom bar: the selected item (by page) shows its icon and label on a tinted pill. */
    private void renderBottom() {
        String selected = "courses".equals(page) || "learning".equals(page) || "assessments".equals(page) ? page : "home".equals(page) || "dashboard".equals(page) ? "home" : "more";
        bottom.removeAllViews();
        for (int i = 0; i < BOTTOM.length; i++) {
            final String id = BOTTOM[i][0];
            boolean on = id.equals(selected);
            LinearLayout item = new LinearLayout(this);
            item.setOrientation(LinearLayout.VERTICAL);
            item.setGravity(Gravity.CENTER);
            item.setPadding(0, Ui.dp(this, 6), 0, Ui.dp(this, 5));
            if (on) item.setBackground(Ui.rounded(Ui.color(this, R.color.tintBlue), Ui.dp(this, 14)));
            ImageView icon = new ImageView(this);
            icon.setImageResource(BOTTOM_ICONS[i]);
            Ui.tint(icon, Ui.color(this, on ? R.color.primary : R.color.textSecondary));
            item.addView(icon, new LinearLayout.LayoutParams(Ui.dp(this, 24), Ui.dp(this, 24)));
            TextView label = Ui.text(this, T.t(BOTTOM[i][1]), 10.5f, Ui.color(this, on ? R.color.primary : R.color.textSecondary), on);
            label.setSingleLine(true);
            label.setEllipsize(android.text.TextUtils.TruncateAt.END);
            label.setGravity(Gravity.CENTER);
            label.setPadding(0, Ui.dp(this, 3), 0, 0);
            item.addView(label, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            item.setContentDescription(T.t(BOTTOM[i][1]));
            item.setClickable(true);
            item.setOnClickListener(v -> {
                if ("more".equals(id)) openDrawer();
                else show(id, null);
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
            bottom.addView(item, lp);
        }
    }

    /** Shows a page by its id. */
    public void show(String id, Bundle args) {
        Fragment f;
        switch (id) {
            case "dashboard": f = new DashboardPage(); break;
            case "courses": f = new CoursesPage(); break;
            case "learning": f = new LearningPage(); break;
            case "assessments": f = new AssessmentsPage(); break;
            case "results": f = new ResultsPage(); break;
            case "license": f = new LicensePage(); break;
            case "downloads": f = new DownloadsPage(); break;
            case "settings": f = new SettingsPage(); break;
            case "about": f = new AboutPage(); break;
            default: id = "home"; f = new HomePage(); break;
        }
        page = id;
        if (args != null) f.setArguments(args);
        getSupportFragmentManager().beginTransaction().replace(R.id.content, f).commitAllowingStateLoss();
        renderBottom();
        renderDrawer();
    }

    public String currentPage() {
        return page;
    }

    @Override
    public void onBackPressed() {
        if (drawerLayout.isDrawerOpen(GravityCompat.START)) drawerLayout.closeDrawers();
        else if (!"home".equals(page)) show("home", null);
        else super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_ENROLL) renderDrawerHeader();
    }

    /** Signs out and returns to the sign-in screen. */
    public void signOut() {
        store.accounts.logout();
        startActivity(new Intent(this, LoginActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NEW_TASK));
        finish();
    }
}
