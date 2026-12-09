package com.selfstudy.learningexplorer.ui;

import android.content.Context;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.TextView;

import com.google.android.material.textfield.TextInputLayout;
import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.data.Store;

import org.json.JSONObject;

import java.io.InputStream;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;

/**
 * User-interface languages: English (source text) and Simplified Chinese,
 * looked up by the English text like the Windows Learning Browser (the
 * dictionary in assets/i18n/zh-CN.json is shared with it). Untranslated text
 * stays English. Course content is shown in the language it was written in.
 */
public final class T {
    private static Map<String, String> zh;
    private static boolean chinese;

    private T() {}

    /** Applies the language setting ("system", "en", "zh-CN"). */
    public static synchronized void init(Context c) {
        String lang = Store.get(c).settings().language;
        chinese = "zh-CN".equals(lang) || ("system".equals(lang) && Locale.getDefault().getLanguage().equals("zh"));
        if (chinese && zh == null) zh = load(c, "i18n/zh-CN.json");
    }

    private static Map<String, String> load(Context c, String asset) {
        Map<String, String> m = new HashMap<>();
        try (InputStream in = c.getAssets().open(asset)) {
            JSONObject o = new JSONObject(Bytes.utf8(Bytes.readAll(in, 4L * 1024 * 1024)));
            for (Iterator<String> it = o.keys(); it.hasNext(); ) {
                String k = it.next();
                m.put(k, o.getString(k));
            }
        } catch (Exception ignored) {
            // English only
        }
        return m;
    }

    public static boolean isChinese() {
        return chinese;
    }

    public static String t(String text) {
        if (text == null) return "";
        if (!chinese || zh == null) return text;
        String v = zh.get(text);
        return v == null ? text : v;
    }

    /** Translates and fills {name} placeholders. */
    public static String t(String text, Object... keyValues) {
        String out = t(text);
        for (int i = 0; i + 1 < keyValues.length; i += 2) out = out.replace("{" + keyValues[i] + "}", String.valueOf(keyValues[i + 1]));
        return out;
    }

    /** Translates the texts and hints of an inflated layout (English in the XML). */
    public static void apply(View v) {
        if (!chinese || v == null) return;
        if (v instanceof TextInputLayout) {
            TextInputLayout l = (TextInputLayout) v;
            if (l.getHint() != null) l.setHint(t(l.getHint().toString()));
        }
        if (v instanceof TextView) {
            TextView tv = (TextView) v;
            if (!(v instanceof EditText) && tv.getText() != null && tv.getText().length() > 0) tv.setText(t(tv.getText().toString()));
            if (tv.getHint() != null) tv.setHint(t(tv.getHint().toString()));
        }
        if (v.getContentDescription() != null) v.setContentDescription(t(v.getContentDescription().toString()));
        if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            for (int i = 0; i < g.getChildCount(); i++) apply(g.getChildAt(i));
        }
    }

    public static void apply(Menu menu) {
        if (!chinese) return;
        for (int i = 0; i < menu.size(); i++) {
            MenuItem m = menu.getItem(i);
            if (m.getTitle() != null) m.setTitle(t(m.getTitle().toString()));
        }
    }
}
