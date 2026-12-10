package com.selfstudy.learningexplorer.ui;

import android.annotation.SuppressLint;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.app.AppCompatDelegate;

import com.google.android.material.button.MaterialButton;
import com.google.android.material.tabs.TabLayout;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.Adaptive;
import com.selfstudy.learningexplorer.core.DocHtml;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Learning;
import com.selfstudy.learningexplorer.data.Store;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.OutputStream;
import java.util.List;
import java.util.Map;

/**
 * Course reader (SRS 9 "course reader"): section text, learning materials,
 * practice questions and notes, with chapter/section navigation, bookmarks
 * and completion. Content is decrypted in memory and shown in a WebView that
 * has no network access and cannot reach files outside the app's assets.
 */
public final class ReaderActivity extends AppCompatActivity {
    public static final String EXTRA_COURSE = "courseId";
    public static final String EXTRA_SECTION = "sectionId";
    private static final int REQ_SAVE = 31;

    private Store store;
    private String courseId;
    private String sectionId;
    private JSONObject doc;
    private Learning.SectionRef ref;
    private List<Learning.SectionRef> flat;
    private Map<String, String> statuses;
    private FrameLayout container;
    private WebView web;
    private TabLayout tabs;
    private TextView titleView;
    private TextView subtitleView;
    private ImageView bookmark;
    private MaterialButton completeButton;
    private MaterialButton prevButton;
    private MaterialButton nextButton;
    private byte[] pendingSave;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = Store.get(this);
        if (store.student() == null) {
            finish();
            return;
        }
        courseId = getIntent().getStringExtra(EXTRA_COURSE);
        sectionId = saved != null ? saved.getString(EXTRA_SECTION) : getIntent().getStringExtra(EXTRA_SECTION);
        buildLayout();
        load();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(EXTRA_SECTION, sectionId);
    }

    private int dp(float v) {
        return Ui.dp(this, v);
    }

    private TextView percentView;
    private android.widget.ProgressBar progressBar;
    private TextView positionView;
    private LinearLayout strip;

    private void buildLayout() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.color(this, R.color.background));
        // App bar (mockup "learning-reader"): back, title, outline, text size, bookmark.
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundResource(R.drawable.bg_appbar);
        bar.setPadding(dp(4), dp(8), dp(4), dp(8));
        bar.addView(iconButton(R.drawable.ic_arrow_left, T.t("Back"), v -> finish()));
        TextView barTitle = Ui.text(this, T.t("Learning"), 22, Color.WHITE, true);
        barTitle.setPadding(dp(6), 0, 0, 0);
        bar.addView(barTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        bar.addView(iconButton(R.drawable.ic_list, T.t("Course Outline"), v -> outline()));
        TextView aa = Ui.text(this, "Aa", 18, Color.WHITE, true);
        aa.setGravity(Gravity.CENTER);
        aa.setBackground(Ui.rounded(Ui.color(this, R.color.primary), dp(10)));
        aa.setContentDescription(T.t("Reading text size"));
        aa.setOnClickListener(v -> textSize());
        bar.addView(aa, Ui.lpMargins(this, dp(52), dp(40), 4, 0, 4, 0));
        bookmark = iconButton(R.drawable.ic_bookmark, T.t("Bookmark"), v -> toggleBookmark());
        bar.addView(bookmark);
        root.addView(bar);

        // Course strip: picture, course, chapter and section, course progress.
        strip = new LinearLayout(this);
        strip.setGravity(Gravity.CENTER_VERTICAL);
        strip.setBackgroundColor(Ui.color(this, R.color.surface));
        strip.setPadding(dp(14), dp(10), dp(14), dp(10));
        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(dp(12), 0, dp(8), 0);
        titleView = Ui.text(this, "", 17, Ui.color(this, R.color.textPrimary), true);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        subtitleView = Ui.text(this, "", 13, Ui.color(this, R.color.textSecondary), false);
        subtitleView.setMaxLines(2);
        subtitleView.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(titleView);
        titles.addView(subtitleView);
        strip.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        LinearLayout pr = new LinearLayout(this);
        pr.setOrientation(LinearLayout.VERTICAL);
        pr.setGravity(Gravity.END);
        percentView = Ui.text(this, "", 15, Ui.color(this, R.color.textPrimary), true);
        pr.addView(percentView);
        progressBar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgressDrawable(getResources().getDrawable(R.drawable.progress_blue));
        pr.addView(progressBar, new LinearLayout.LayoutParams(dp(84), dp(8)));
        strip.addView(pr);
        root.addView(strip);

        tabs = new TabLayout(this);
        tabs.setTabMode(TabLayout.MODE_SCROLLABLE);
        tabs.setBackgroundColor(Ui.color(this, R.color.surface));
        tabs.setSelectedTabIndicatorColor(Ui.color(this, R.color.primary));
        tabs.setTabTextColors(Ui.color(this, R.color.textSecondary), Ui.color(this, R.color.primary));
        root.addView(tabs);
        tabs.addOnTabSelectedListener(new TabLayout.OnTabSelectedListener() {
            @Override
            public void onTabSelected(TabLayout.Tab tab) {
                showTab(tab.getPosition());
            }

            @Override
            public void onTabUnselected(TabLayout.Tab tab) {
            }

            @Override
            public void onTabReselected(TabLayout.Tab tab) {
            }
        });

        container = new FrameLayout(this);
        root.addView(container, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        LinearLayout bottom = new LinearLayout(this);
        bottom.setGravity(Gravity.CENTER_VERTICAL);
        bottom.setBackgroundColor(Ui.color(this, R.color.surface));
        bottom.setPadding(dp(10), dp(8), dp(10), dp(8));
        prevButton = new MaterialButton(this);
        prevButton.setText("‹  " + T.t("Previous"));
        prevButton.setSingleLine(true);
        prevButton.setBackgroundTintList(android.content.res.ColorStateList.valueOf(Ui.color(this, R.color.tintBlue)));
        prevButton.setTextColor(Ui.color(this, R.color.primary));
        androidx.core.view.ViewCompat.setElevation(prevButton, 0);
        prevButton.setOnClickListener(v -> go(-1));
        LinearLayout mid = new LinearLayout(this);
        mid.setOrientation(LinearLayout.VERTICAL);
        mid.setGravity(Gravity.CENTER);
        positionView = Ui.text(this, "", 15, Ui.color(this, R.color.textPrimary), true);
        positionView.setGravity(Gravity.CENTER);
        mid.addView(positionView);
        completeButton = new MaterialButton(this, null, R.attr.leOutlinedButtonStyle);
        completeButton.setSingleLine(true);
        completeButton.setTextSize(13);
        completeButton.setMinHeight(dp(38));
        completeButton.setMinimumHeight(dp(38));
        completeButton.setOnClickListener(v -> complete());
        mid.addView(completeButton, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(42)));
        nextButton = new MaterialButton(this);
        nextButton.setText(T.t("Next") + "  ›");
        nextButton.setSingleLine(true);
        nextButton.setOnClickListener(v -> go(1));
        for (MaterialButton mb : new MaterialButton[] {prevButton, completeButton, nextButton}) {
            // Material's wide letter spacing does not fit three buttons on a phone.
            if (Build.VERSION.SDK_INT >= 21) mb.setLetterSpacing(0f);
            mb.setAllCaps(false);
            mb.setPadding(dp(10), mb.getPaddingTop(), dp(10), mb.getPaddingBottom());
        }
        bottom.addView(prevButton, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        LinearLayout.LayoutParams midLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.3f);
        midLp.leftMargin = dp(6);
        midLp.rightMargin = dp(6);
        bottom.addView(mid, midLp);
        bottom.addView(nextButton, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        root.addView(bottom);
        setContentView(root);
    }

    private ImageView iconButton(int icon, String description, View.OnClickListener l) {
        ImageView b = new ImageView(this);
        b.setImageResource(icon);
        Ui.tint(b, Color.WHITE);
        b.setPadding(dp(10), dp(10), dp(10), dp(10));
        b.setContentDescription(description);
        b.setOnClickListener(l);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(46), dp(46)));
        return b;
    }

    /* ---------------- loading ---------------- */

    private void load() {
        final boolean first = ref == null;
        if (first) {
            // Opening a course decrypts it the first time: show that something is happening.
            container.removeAllViews();
            container.addView(Ui.spinner(this));
        }
        final Throwable[] failure = new Throwable[1];
        Ui.run(this, () -> {
            try {
                doc = store.library.load(courseId);
                flat = Learning.flatSections(doc);
                if (flat.isEmpty()) throw new UserException("This course has no sections.");
                if (sectionId == null) sectionId = flat.get(0).section.optString("id");
                ref = store.learning.open(courseId, sectionId);
                statuses = store.learning.statuses(courseId);
                return store.learning.isBookmarked(sectionId);
            } catch (Exception e) {
                failure[0] = e;
                return null;
            }
        }, marked -> {
            if (marked == null) {
                // Nothing to show yet (no license, damaged package...): explain and close; later failures keep the open section.
                if (first && ref == null) Ui.errorAndFinish(this, failure[0]);
                else Ui.error(this, failure[0]);
                return;
            }
            render(marked);
        });
    }

    private void render(boolean marked) {
        String courseTitle = doc.optJSONObject("course").optString("title");
        titleView.setText(courseTitle);
        subtitleView.setText(ref.chapter.optString("title") + "  ›  " + ref.section.optString("title"));
        if (strip.getChildCount() == 2) strip.addView(Ui.courseBadge(this, courseTitle, 50), 0);
        int done = 0;
        for (Learning.SectionRef r : flat) if (Learning.COMPLETED.equals(statuses.get(r.section.optString("id")))) done++;
        int pct = flat.isEmpty() ? 0 : Math.round(100f * done / flat.size());
        percentView.setText(pct + "%");
        progressBar.setProgress(pct);
        positionView.setText(T.t("Section") + " " + (ref.index + 1) + " / " + flat.size());
        bookmark.setAlpha(marked ? 1f : 0.55f);
        Ui.tint(bookmark, marked ? Ui.color(this, R.color.scoreYellow) : Color.WHITE);
        boolean isDone = Learning.COMPLETED.equals(statuses.get(sectionId));
        completeButton.setText(T.t(isDone ? "Completed" : "Mark complete"));
        completeButton.setEnabled(!isDone);
        prevButton.setEnabled(ref.index > 0);
        nextButton.setEnabled(ref.index < flat.size() - 1);
        JSONArray qs = ref.section.optJSONArray("questions");
        JSONArray mats = ref.section.optJSONArray("materials");
        tabs.removeAllTabs();
        tabs.addTab(tabs.newTab().setText(T.t("Content")), false);
        tabs.addTab(tabs.newTab().setText(T.t("Resources") + (mats != null && mats.length() > 0 ? " (" + mats.length() + ")" : "")), false);
        tabs.addTab(tabs.newTab().setText(T.t("Practice") + (qs != null && qs.length() > 0 ? " (" + qs.length() + ")" : "")), false);
        tabs.addTab(tabs.newTab().setText(T.t("Notes")), false);
        TabLayout.Tab first = tabs.getTabAt(0);
        if (first != null) first.select();
        showTab(0);
    }

    private void showTab(int i) {
        if (ref == null) return;
        saveScroll();
        container.removeAllViews();
        if (web != null) {
            web.destroy();
            web = null;
        }
        if (i == 0) showContent();
        else if (i == 1) showMaterials();
        else if (i == 2) showPractice();
        else showNotes();
    }

    /* ---------------- content ---------------- */

    private boolean dark() {
        int mode = AppCompatDelegate.getDefaultNightMode();
        if (mode == AppCompatDelegate.MODE_NIGHT_YES) return true;
        if (mode == AppCompatDelegate.MODE_NIGHT_NO) return false;
        return (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView newWebView() {
        WebView w = new WebView(this);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true); // KaTeX only; no JavaScript interface is exposed.
        s.setAllowContentAccess(false);
        s.setBlockNetworkLoads(true);
        if (Build.VERSION.SDK_INT >= 16) {
            s.setAllowFileAccessFromFileURLs(false);
            s.setAllowUniversalAccessFromFileURLs(false);
        }
        w.setBackgroundColor(Ui.color(this, R.color.background));
        w.setWebViewClient(new WebViewClient() {
            @SuppressWarnings("deprecation")
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                if (!url.startsWith(DocHtml.ASSET_URL)) return null;
                String id = url.substring(DocHtml.ASSET_URL.length());
                try {
                    byte[] data = store.library.asset(courseId, id);
                    JSONObject info = store.library.assetInfo(courseId, id);
                    return new WebResourceResponse(info == null ? "application/octet-stream" : info.optString("mimeType"), null, new ByteArrayInputStream(data));
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url.startsWith("http://") || url.startsWith("https://"))
                    Ui.confirm(ReaderActivity.this, "Open link", url, "Open", false, () -> {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                        } catch (Exception ignored) {
                            // no browser
                        }
                    });
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                final float pos = store.learning.scroll(sectionId);
                if (pos > 0) view.postDelayed(() -> view.scrollTo(0, Math.round(pos * view.getContentHeight() * view.getScale())), 300);
            }
        });
        return w;
    }

    private void showContent() {
        web = newWebView();
        JSONObject sdoc = ref.section.optJSONObject("doc");
        String html;
        if (DocHtml.hasContent(sdoc)) {
            String body = DocHtml.render(sdoc);
            if (!startsWithTitle(sdoc, ref.section.optString("title"))) body = "<h1>" + DocHtml.escape(ref.section.optString("title")) + "</h1>" + body;
            html = body;
        } else html = "<h1>" + DocHtml.escape(ref.section.optString("title")) + "</h1><p>" + DocHtml.escape(T.t("This section has no text. See its materials and practice.")) + "</p>";
        web.loadDataWithBaseURL("file:///android_asset/reader/", DocHtml.page(html, store.settings().readerFontPercent, dark()), "text/html", "utf-8", null);
        container.addView(web);
    }

    private static boolean startsWithTitle(JSONObject sdoc, String title) {
        JSONArray c = sdoc.optJSONArray("content");
        JSONObject first = c == null ? null : c.optJSONObject(0);
        return first != null && "heading".equals(first.optString("type")) && DocHtml.plainText(first).trim().equalsIgnoreCase(title.trim());
    }

    private void saveScroll() {
        if (web == null || web.getContentHeight() <= 0) return;
        store.learning.saveScroll(sectionId, web.getScrollY() / (web.getContentHeight() * web.getScale()));
    }

    @Override
    protected void onPause() {
        super.onPause();
        saveScroll();
        Media.stop();
    }

    /* ---------------- materials ---------------- */

    private LinearLayout scrollColumn() {
        ScrollView sv = new ScrollView(this);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        int p = (int) getResources().getDimension(R.dimen.page_padding);
        col.setPadding(p, p, p, p);
        sv.addView(col);
        container.addView(sv);
        return col;
    }

    private LinearLayout card(LinearLayout parent) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackgroundResource(R.drawable.bg_card);
        c.setPadding(dp(14), dp(12), dp(14), dp(12));
        parent.addView(c, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 12));
        return c;
    }

    private void emptyNote(LinearLayout col, String text) {
        TextView t = Ui.text(this, T.t(text), 15, Ui.color(this, R.color.textSecondary), false);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(40), 0, dp(40));
        col.addView(t);
    }

    private void showMaterials() {
        LinearLayout col = scrollColumn();
        JSONArray mats = Learning.sorted(ref.section.optJSONArray("materials"));
        if (mats.length() == 0) emptyNote(col, "No resources in this section");
        for (int i = 0; i < mats.length(); i++) {
            JSONObject m = mats.optJSONObject(i);
            JSONObject body = m.optJSONObject("body");
            if (body == null) continue;
            LinearLayout c = card(col);
            c.addView(Ui.text(this, m.optString("title"), 16, Ui.color(this, R.color.textPrimary), true));
            String kind = body.optString("kind");
            if ("code".equals(kind)) codeMaterial(c, body);
            else if ("media".equals(kind)) mediaMaterial(c, body);
            else if ("attachment".equals(kind)) attachmentMaterial(c, body);
        }
    }

    private void codeMaterial(LinearLayout c, final JSONObject body) {
        final String language = body.optString("language");
        final String source = body.optString("source");
        HorizontalScrollView hs = new HorizontalScrollView(this);
        TextView code = Ui.text(this, numbered(source, body.optJSONObject("style") == null || body.optJSONObject("style").optBoolean("lineNumbers", true)), 13, 0xFFE2E8F0, false);
        code.setTypeface(Typeface.MONOSPACE);
        code.setPadding(dp(12), dp(10), dp(12), dp(10));
        code.setTextIsSelectable(true);
        hs.addView(code);
        hs.setBackground(Ui.rounded(0xFF0F172A, dp(10)));
        c.addView(hs, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 8, 0, 6));
        if (!body.optString("caption").isEmpty()) c.addView(Ui.text(this, body.optString("caption"), 13, Ui.color(this, R.color.textSecondary), false));
        LinearLayout row = new LinearLayout(this);
        TextView lang = Ui.text(this, language.toUpperCase(), 12, Ui.color(this, R.color.primary), true);
        row.addView(lang, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        row.setGravity(Gravity.CENTER_VERTICAL);
        if (body.optBoolean("runnable") && CodeRunner.canRun(language)) {
            MaterialButton run = new MaterialButton(this);
            run.setText(T.t("Run"));
            run.setIconResource(R.drawable.ic_play);
            run.setOnClickListener(v -> CodeRunner.run(this, language, source));
            row.addView(run);
        } else if (body.optBoolean("runnable")) {
            row.addView(Ui.text(this, T.t("Runs on the Windows Learning Browser (needs Python or Java)."), 12, Ui.color(this, R.color.textSecondary), false));
        }
        c.addView(row);
    }

    private static String numbered(String source, boolean numbers) {
        if (!numbers) return source;
        String[] lines = source.split("\n", -1);
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < lines.length; i++) {
            b.append(String.format(java.util.Locale.ROOT, "%3d  ", i + 1)).append(lines[i]);
            if (i < lines.length - 1) b.append('\n');
        }
        return b.toString();
    }

    private void mediaMaterial(LinearLayout c, JSONObject body) {
        final String id = body.isNull("assetId") ? null : body.optString("assetId", null);
        if (id == null) return;
        JSONObject info = store.library.assetInfo(courseId, id);
        String mime = info == null ? "" : info.optString("mimeType");
        if (mime.startsWith("image/")) {
            final ImageView iv = new ImageView(this);
            iv.setAdjustViewBounds(true);
            c.addView(iv, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 8, 0, 4));
            Ui.run(this, () -> {
                byte[] d = store.library.asset(courseId, id);
                BitmapFactory.Options o = new BitmapFactory.Options();
                o.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(d, 0, d.length, o);
                o.inSampleSize = 1;
                while (Math.max(o.outWidth, o.outHeight) / o.inSampleSize > 2000) o.inSampleSize *= 2;
                o.inJustDecodeBounds = false;
                return BitmapFactory.decodeByteArray(d, 0, d.length, o);
            }, iv::setImageBitmap);
        } else if (mime.startsWith("audio/")) {
            MaterialButton play = new MaterialButton(this);
            play.setText(T.t("Play"));
            play.setIconResource(R.drawable.ic_volume_2);
            play.setOnClickListener(v -> Media.play(this, courseId, id));
            c.addView(play);
        } else if (mime.startsWith("video/")) {
            MaterialButton play = new MaterialButton(this);
            play.setText(T.t("Play"));
            play.setIconResource(R.drawable.ic_play);
            play.setOnClickListener(v -> startActivity(new Intent(this, VideoActivity.class).putExtra(VideoActivity.EXTRA_COURSE, courseId).putExtra(VideoActivity.EXTRA_ASSET, id)));
            c.addView(play);
        } else c.addView(Ui.text(this, info == null ? "" : info.optString("fileName"), 14, Ui.color(this, R.color.textSecondary), false));
        if (!body.optString("caption").isEmpty()) c.addView(Ui.text(this, body.optString("caption"), 13, Ui.color(this, R.color.textSecondary), false));
    }

    private void attachmentMaterial(LinearLayout c, JSONObject body) {
        final String id = body.isNull("assetId") ? null : body.optString("assetId", null);
        if (!body.optString("description").isEmpty()) c.addView(Ui.text(this, body.optString("description"), 14, Ui.color(this, R.color.textSecondary), false));
        if (id == null) return;
        final JSONObject info = store.library.assetInfo(courseId, id);
        final String name = info == null ? id + ".bin" : info.optString("fileName");
        c.addView(Ui.text(this, name + (info == null ? "" : "  ·  " + Ui.size(info.optLong("size"))), 13, Ui.color(this, R.color.textSecondary), false));
        MaterialButton save = new MaterialButton(this);
        save.setText(T.t("Save"));
        save.setIconResource(R.drawable.ic_file_down);
        save.setOnClickListener(v -> saveAttachment(id, name, info == null ? "application/octet-stream" : info.optString("mimeType")));
        c.addView(save);
    }

    private void saveAttachment(final String id, final String name, final String mime) {
        if (Build.VERSION.SDK_INT < 19) {
            Ui.info(this, "Save", T.t("Saving files needs Android 4.4 or newer."));
            return;
        }
        Ui.run(this, () -> store.library.asset(courseId, id), data -> {
            pendingSave = data;
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime.isEmpty() ? "application/octet-stream" : mime).putExtra(Intent.EXTRA_TITLE, name);
            startActivityForResult(i, REQ_SAVE);
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_SAVE) return;
        final byte[] bytes = pendingSave;
        pendingSave = null;
        if (resultCode != RESULT_OK || data == null || data.getData() == null || bytes == null) return;
        final Uri uri = data.getData();
        Ui.run(this, () -> {
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new UserException("The file could not be saved.");
                out.write(bytes);
            }
            return true;
        }, ok -> Ui.toast(this, T.t("Saved.")));
    }

    /* ---------------- practice ---------------- */

    private void showPractice() {
        LinearLayout col = scrollColumn();
        JSONArray qs = Learning.sorted(ref.section.optJSONArray("questions"));
        if (qs.length() == 0) emptyNote(col, "No practice questions in this section");
        // Adaptive practice: open questions first, the one closest to a 75% chance of success recommended.
        Adaptive.Ranking ranking = null;
        try {
            ranking = store.learning.practiceRanking(courseId, qs);
            java.util.Map<String, JSONObject> byId = new java.util.HashMap<>();
            for (int i = 0; i < qs.length(); i++) byId.put(qs.optJSONObject(i).optString("id"), qs.optJSONObject(i));
            JSONArray ordered = new JSONArray();
            for (String id : ranking.order) ordered.put(byId.get(id));
            qs = ordered;
        } catch (Exception e) {
            ranking = null; // keep the author's order
        }
        for (int i = 0; i < qs.length(); i++) {
            final JSONObject q = qs.optJSONObject(i);
            final LinearLayout c = card(col);
            c.addView(Ui.text(this, T.t("Question {i} of {n}", "i", i + 1, "n", qs.length()) + "  ·  " + T.t("Score: {n} points", "n", Ui.num(q.optDouble("weight", 1))), 12, Ui.color(this, R.color.primary), true));
            Adaptive.Hint hint = ranking == null ? null : ranking.hints.get(q.optString("id"));
            if (hint != null) c.addView(fitRow(hint));
            final QuestionView qv = new QuestionView(this, q, courseId);
            c.addView(qv, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 6));
            final TextView result = Ui.text(this, "", 14, Ui.color(this, R.color.textPrimary), true);
            final MaterialButton check = new MaterialButton(this);
            check.setText(T.t("Check answer"));
            check.setOnClickListener(v -> {
                final JSONObject r = qv.response();
                if (r == null) {
                    Ui.toast(this, T.t("Answer the question first."));
                    return;
                }
                check.setEnabled(false);
                Ui.run(this, () -> store.learning.practiceCheck(courseId, q.optString("id"), r), o -> {
                    String s = o.correct ? T.t("Correct") : o.fraction > 0 ? T.t("Not fully correct") + " (" + Math.round(o.fraction * 100) + "%)" : T.t("Not correct");
                    if (o.scoreDelta != 0) s += "  ·  " + T.t("learning score") + " " + (o.scoreDelta > 0 ? "+" : "") + o.scoreDelta;
                    result.setText(s);
                    result.setTextColor(Ui.color(this, o.correct ? R.color.green : R.color.red));
                    if (o.reveal) qv.showCorrect();
                    else qv.lock();
                });
            });
            c.addView(result);
            c.addView(check);
        }
    }

    /** "Recommended next" and the fit of a practice question (easy for you / just right / challenging / mastered). */
    private View fitRow(Adaptive.Hint hint) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(0, Ui.dp(this, 4), 0, 0);
        if (hint.recommended) row.addView(chip(T.t("Recommended next"), 0xFF047857, 0xFFD1FAE5));
        String label = hint.mastered ? T.t("Mastered") : "easy".equals(hint.fit) ? T.t("Easy for you") : "hard".equals(hint.fit) ? T.t("Challenging") : T.t("Just right");
        int fg = hint.mastered ? 0xFF475569 : "easy".equals(hint.fit) ? 0xFF047857 : "hard".equals(hint.fit) ? 0xFFC2410C : 0xFF0369A1;
        int bg = hint.mastered ? 0xFFF1F5F9 : "easy".equals(hint.fit) ? 0xFFECFDF5 : "hard".equals(hint.fit) ? 0xFFFFF7ED : 0xFFE0F2FE;
        row.addView(chip(label, fg, bg));
        return row;
    }

    private TextView chip(String text, int fg, int bg) {
        TextView v = Ui.text(this, text, 12, fg, true);
        android.graphics.drawable.GradientDrawable d = new android.graphics.drawable.GradientDrawable();
        d.setColor(bg);
        d.setCornerRadius(Ui.dp(this, 12));
        v.setBackgroundDrawable(d);
        v.setPadding(Ui.dp(this, 10), Ui.dp(this, 2), Ui.dp(this, 10), Ui.dp(this, 2));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.rightMargin = Ui.dp(this, 6);
        v.setLayoutParams(lp);
        return v;
    }

    /* ---------------- notes ---------------- */

    private void showNotes() {
        final LinearLayout col = scrollColumn();
        MaterialButton add = new MaterialButton(this);
        add.setText(T.t("Write a note about this section..."));
        add.setIconResource(R.drawable.ic_sticky_note);
        add.setOnClickListener(v -> Ui.prompt(this, "Notes", null, "", false, 4, text -> Ui.run(this, () -> {
            store.learning.addNote(courseId, sectionId, ref.section.optString("title"), text);
            return true;
        }, ok -> showTab(tabs.getSelectedTabPosition()))));
        col.addView(add);
        Ui.run(this, () -> store.learning.notes(courseId, sectionId), notes -> {
            if (notes.isEmpty()) emptyNote(col, "No notes for this section yet");
            for (final ContentValues n : notes) {
                LinearLayout c = card(col);
                TextView t = Ui.text(this, n.getAsString("text"), 15, Ui.color(this, R.color.textPrimary), false);
                t.setTextIsSelectable(true);
                c.addView(t);
                c.addView(Ui.text(this, Ui.dateTime(n.getAsString("updated_at")), 12, Ui.color(this, R.color.textSecondary), false));
                LinearLayout row = new LinearLayout(this);
                row.setGravity(Gravity.END);
                MaterialButton edit = new MaterialButton(this, null, R.attr.borderlessButtonStyle);
                edit.setText(T.t("Edit"));
                edit.setOnClickListener(v -> Ui.prompt(this, "Edit", null, n.getAsString("text"), false, 4, text -> Ui.run(this, () -> {
                    store.learning.updateNote(n.getAsString("id"), text);
                    return true;
                }, ok -> showTab(tabs.getSelectedTabPosition()))));
                MaterialButton del = new MaterialButton(this, null, R.attr.borderlessButtonStyle);
                del.setText(T.t("Delete"));
                del.setTextColor(Ui.color(this, R.color.red));
                del.setOnClickListener(v -> Ui.confirm(this, "Delete", T.t("Delete this note?"), "Delete", true, () -> Ui.run(this, () -> {
                    store.learning.deleteNote(n.getAsString("id"));
                    return true;
                }, ok -> showTab(tabs.getSelectedTabPosition()))));
                row.addView(edit);
                row.addView(del);
                c.addView(row);
            }
        });
    }

    /* ---------------- navigation ---------------- */

    /** "Aa": the next reading text size (90 % … 150 %), applied to the content at once. */
    private void textSize() {
        int[] sizes = {90, 100, 115, 130, 150};
        com.selfstudy.learningexplorer.data.Settings st = store.settings();
        int next = sizes[0];
        for (int i = 0; i < sizes.length; i++) if (sizes[i] == st.readerFontPercent) next = sizes[(i + 1) % sizes.length];
        st.readerFontPercent = next;
        store.saveSettings(st);
        Ui.toast(this, T.t("Reading text size") + ": " + next + "%");
        if (tabs.getSelectedTabPosition() == 0) showTab(0);
    }

    private void go(int delta) {
        if (ref == null) return;
        int i = ref.index + delta;
        if (i < 0 || i >= flat.size()) return;
        saveScroll();
        sectionId = flat.get(i).section.optString("id");
        load();
    }

    private void complete() {
        if (ref == null) return;
        completeButton.setEnabled(false);
        Ui.run(this, () -> store.learning.complete(courseId, sectionId), delta -> {
            statuses.put(sectionId, Learning.COMPLETED);
            completeButton.setText(T.t("Completed"));
            completeButton.setEnabled(false);
            if (delta != 0) Ui.toast(this, T.t("Section completed: +{n} learning score", "n", delta));
            else Ui.toast(this, T.t("Completed"));
        }, () -> {
            if (!Learning.COMPLETED.equals(statuses.get(sectionId))) completeButton.setEnabled(true);
        });
    }

    private void toggleBookmark() {
        Ui.run(this, () -> store.learning.toggleBookmark(courseId, sectionId), on -> {
            bookmark.setAlpha(on ? 1f : 0.55f);
            Ui.tint(bookmark, on ? Ui.color(this, R.color.scoreYellow) : Color.WHITE);
            Ui.toast(this, T.t(on ? "Bookmarked" : "Bookmark removed"));
        });
    }

    private void outline() {
        if (flat == null) return;
        String[] items = new String[flat.size()];
        String chapter = null;
        for (int i = 0; i < flat.size(); i++) {
            Learning.SectionRef r = flat.get(i);
            String st = statuses.get(r.section.optString("id"));
            String mark = Learning.COMPLETED.equals(st) ? "✓ " : Learning.IN_PROGRESS.equals(st) ? "▶ " : "○ ";
            String ch = r.chapter.optString("title");
            items[i] = (ch.equals(chapter) ? "" : T.t("Chapter {n}", "n", r.chapterIndex + 1) + ": " + ch + "\n") + "    " + mark + r.section.optString("title");
            chapter = ch;
        }
        new AlertDialog.Builder(this).setTitle(T.t("Course Outline")).setSingleChoiceItems(items, ref.index, (d, which) -> {
            d.dismiss();
            go(which - ref.index);
        }).setNegativeButton(T.t("Cancel"), null).show();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (web != null) web.destroy();
    }
}
