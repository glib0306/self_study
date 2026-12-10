package com.selfstudy.learningexplorer.ui;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.content.Context;
import android.os.Build;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.FaceMatch;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;

/**
 * Face recognition with the same face-api models as the Windows Learning
 * Browser (so a face template means the same on both), running in an
 * invisible, offline WebView: the page and models come from the app's assets
 * through a private origin, nothing is loaded from the network, and pictures
 * are analysed in memory only. Needs Android 5.0+ (a modern WebView).
 */
public final class FaceEngine {
    public static final String ORIGIN = "https://le.local/";

    public interface Listener {
        void onReady();

        /** Faces found in the picture (left to right) and the picture width. */
        void onFaces(int requestId, JSONArray faces, int width);

        void onError(int requestId, String message);
    }

    private final WebView web;
    private final Listener listener;
    private boolean ready;

    public static boolean supported() {
        return Build.VERSION.SDK_INT >= 21;
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @TargetApi(21)
    public FaceEngine(final Context context, Listener listener) {
        this.listener = listener;
        web = new WebView(context);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // The app has no INTERNET permission: passing false here throws a SecurityException.
        // Nothing needs the network; the page and models are served from assets by serve().
        s.setBlockNetworkLoads(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.addJavascriptInterface(new Bridge(), "LEFace");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serve(context, request.getUrl().toString());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript("window.leInit()", null);
            }
        });
        web.loadUrl(ORIGIN + "face/face.html");
    }

    /** Serves only the face page, its script and models from assets; every other request is refused. */
    @TargetApi(21)
    static WebResourceResponse serve(Context c, String url) {
        if (!url.startsWith(ORIGIN)) return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, null);
        String path = url.substring(ORIGIN.length());
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        if (!path.startsWith("face/") || path.contains("..")) return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, null);
        String mime = path.endsWith(".html") ? "text/html" : path.endsWith(".js") ? "application/javascript" : path.endsWith(".json") ? "application/json" : "application/octet-stream";
        try {
            InputStream in = c.getAssets().open(path);
            return new WebResourceResponse(mime, "utf-8", in);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, null);
        }
    }

    public boolean isReady() {
        return ready;
    }

    /** Analyses a JPEG picture. */
    @TargetApi(19)
    public void detect(int requestId, byte[] jpeg) {
        web.evaluateJavascript("window.leDetect(" + requestId + ", 'data:image/jpeg;base64," + Bytes.base64(jpeg) + "')", null);
    }

    public void destroy() {
        web.destroy();
    }

    private final class Bridge {
        @JavascriptInterface
        public void onReady(String backend) {
            Ui.post(() -> {
                ready = true;
                listener.onReady();
            });
        }

        @JavascriptInterface
        public void onResult(final String id, final String json) {
            Ui.post(() -> {
                try {
                    JSONObject o = new JSONObject(json);
                    listener.onFaces(Integer.parseInt(id), o.getJSONArray("faces"), o.getInt("width"));
                } catch (Exception e) {
                    listener.onError(Integer.parseInt(id), "The face recognition component could not be loaded.");
                }
            });
        }

        @JavascriptInterface
        public void onError(final String id, final String message) {
            Ui.post(() -> listener.onError("load".equals(id) ? -1 : Integer.parseInt(id), "The face recognition component could not be loaded."));
        }
    }

    /**
     * The descriptor of the single face in the picture, with the same rules as
     * on Windows: exactly one face, and large enough.
     */
    public static double[] single(JSONArray faces, int width) throws com.selfstudy.learningexplorer.core.UserException {
        if (faces.length() == 0) throw new com.selfstudy.learningexplorer.core.UserException("No face detected. Look at the camera in good light.");
        if (faces.length() > 1) throw new com.selfstudy.learningexplorer.core.UserException("More than one face is visible. Only the student should be in front of the camera.");
        JSONObject f = faces.optJSONObject(0);
        if (f.optJSONObject("box").optDouble("width") < Math.max(60, width * 0.12)) throw new com.selfstudy.learningexplorer.core.UserException("Move closer to the camera.");
        return FaceMatch.parse(f.optJSONArray("descriptor"));
    }
}
