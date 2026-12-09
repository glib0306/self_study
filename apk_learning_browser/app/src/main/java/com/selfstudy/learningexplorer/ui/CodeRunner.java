package com.selfstudy.learningexplorer.ui;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Build;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.appcompat.app.AlertDialog;

import com.selfstudy.learningexplorer.core.DocHtml;

import org.json.JSONObject;

/**
 * Runs JavaScript and HTML code examples in an isolated WebView with network,
 * file and content access turned off. Python and Java examples need a desktop
 * runtime and are shown read-only on Android.
 */
public final class CodeRunner {
    private CodeRunner() {}

    public static boolean canRun(String language) {
        return Build.VERSION.SDK_INT >= 19 && ("javascript".equals(language) || "html".equals(language));
    }

    @SuppressLint("SetJavaScriptEnabled")
    private static WebView sandbox(Activity a) {
        WebView w = new WebView(a);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setBlockNetworkLoads(true);
        s.setBlockNetworkImage(true);
        w.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return true;
            }
        });
        return w;
    }

    public static void run(final Activity a, String language, String source) {
        if ("html".equals(language)) {
            WebView w = sandbox(a);
            w.loadDataWithBaseURL("about:blank", source, "text/html", "utf-8", null);
            FrameLayout box = new FrameLayout(a);
            box.addView(w, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, Ui.dp(a, 420)));
            new AlertDialog.Builder(a).setTitle(T.t("Result")).setView(box).setPositiveButton(T.t("OK"), (d, x) -> w.destroy()).show();
            return;
        }
        final WebView w = sandbox(a);
        String page = "<!DOCTYPE html><html><body><script>var __out=[];"
            + "console.log=console.info=console.warn=console.error=function(){__out.push(Array.prototype.map.call(arguments,function(x){return typeof x==='object'?JSON.stringify(x):String(x);}).join(' '));};"
            + "window.__run=function(src){try{var r=(0,eval)(src);if(r!==undefined&&!__out.length)__out.push(String(r));}catch(e){__out.push('Error: '+e.message);}return __out.join('\\n');};"
            + "</script></body></html>";
        final String src = JSONObject.quote(source);
        w.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                if (Build.VERSION.SDK_INT < 19) return;
                view.evaluateJavascript("window.__run(" + src + ")", value -> {
                    String out;
                    try {
                        out = value == null || "null".equals(value) ? "" : new org.json.JSONArray("[" + value + "]").getString(0);
                    } catch (Exception e) {
                        out = value;
                    }
                    w.destroy();
                    new AlertDialog.Builder(a).setTitle(T.t("Result")).setMessage(out.isEmpty() ? T.t("(no output)") : out).setPositiveButton(T.t("OK"), null).show();
                });
            }
        });
        w.loadDataWithBaseURL("about:blank", page, "text/html", "utf-8", null);
    }

    /** HTML of a code listing for the reader. */
    public static String listing(String source, String language, boolean lineNumbers) {
        StringBuilder b = new StringBuilder();
        DocHtml.code(source, language, lineNumbers, b);
        return b.toString();
    }
}
