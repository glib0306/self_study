package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Renders a course rich-text document (the editor's TipTap/ProseMirror JSON,
 * see problem_editor/shared/domain.ts RichDoc) into safe HTML for the reader
 * WebView. The same node and mark set as the Windows DocView: every text is
 * escaped, only checked colours/fonts/sizes pass, links must be http(s),
 * images refer to package assets through the pe-asset:// scheme, and math is
 * left as LaTeX for KaTeX (bundled in the app) to render.
 */
public final class DocHtml {
    /** Quote box colours and shapes the Problem Editor offers (assets/reader/reader.css). */
    private static final List<String> BOX_TONES = Arrays.asList("blue", "green", "amber", "red", "purple", "gray");
    private static final List<String> BOX_SHAPES = Arrays.asList("bar", "box", "rounded", "outline");

    private static final Pattern SAFE_COLOR = Pattern.compile("^(#[0-9a-fA-F]{3,8}|rgba?\\([\\d\\s.,%]+\\)|[a-zA-Z]{3,20})$");
    private static final Pattern SAFE_FONT = Pattern.compile("^[\\w\\s,'\"-]{1,80}$");
    private static final Pattern SAFE_SIZE = Pattern.compile("^\\d{1,3}(\\.\\d+)?(px|pt|em|rem|%)$");
    private static final Pattern ASSET_ID = Pattern.compile("^[A-Za-z0-9_-]{1,64}$");
    private static final Pattern HTTP = Pattern.compile("^https?://.*", Pattern.CASE_INSENSITIVE);
    public static final String ASSET_URL = "pe-asset://asset/";

    private DocHtml() {}

    public static String escape(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '<': b.append("&lt;"); break;
                case '>': b.append("&gt;"); break;
                case '&': b.append("&amp;"); break;
                case '"': b.append("&quot;"); break;
                case '\'': b.append("&#39;"); break;
                default: b.append(c);
            }
        }
        return b.toString();
    }

    public static String render(JSONObject doc) {
        StringBuilder b = new StringBuilder();
        if (doc != null) node(doc, b);
        return b.toString();
    }

    /** True when the document has any visible content (text, image or math). */
    public static boolean hasContent(JSONObject doc) {
        if (doc == null) return false;
        String s = doc.toString();
        return s.contains("\"text\"") || s.contains("\"image\"") || s.contains("\"math");
    }

    public static String plainText(JSONObject node) {
        if (node == null) return "";
        String type = node.optString("type");
        if ("text".equals(type)) return node.optString("text");
        if ("hardBreak".equals(type)) return "\n";
        StringBuilder b = new StringBuilder();
        JSONArray c = node.optJSONArray("content");
        for (int i = 0; c != null && i < c.length(); i++) {
            b.append(plainText(c.optJSONObject(i)));
            String t = c.optJSONObject(i) == null ? "" : c.optJSONObject(i).optString("type");
            if ("paragraph".equals(t) || "heading".equals(t)) b.append('\n');
        }
        return b.toString();
    }

    private static String align(JSONObject attrs) {
        String a = attrs == null ? "" : attrs.optString("textAlign");
        return "left".equals(a) || "center".equals(a) || "right".equals(a) || "justify".equals(a) ? " style=\"text-align:" + a + "\"" : "";
    }

    private static void kids(JSONObject node, StringBuilder b) {
        JSONArray c = node.optJSONArray("content");
        for (int i = 0; c != null && i < c.length(); i++) {
            JSONObject k = c.optJSONObject(i);
            if (k != null) node(k, b);
        }
    }

    private static void node(JSONObject n, StringBuilder b) {
        JSONObject a = n.optJSONObject("attrs");
        if (a == null) a = new JSONObject();
        switch (n.optString("type")) {
            case "doc":
                kids(n, b);
                break;
            case "paragraph":
                b.append("<p").append(align(a)).append('>');
                kids(n, b);
                b.append("</p>");
                break;
            case "text":
                text(n, b);
                break;
            case "heading": {
                int level = Math.min(4, Math.max(1, a.optInt("level", 2)));
                b.append("<h").append(level).append(align(a)).append('>');
                kids(n, b);
                b.append("</h").append(level).append('>');
                break;
            }
            case "bulletList":
                b.append("<ul>");
                kids(n, b);
                b.append("</ul>");
                break;
            case "orderedList": {
                int start = a.optInt("start", 1);
                b.append(start > 1 ? "<ol start=\"" + start + "\">" : "<ol>");
                kids(n, b);
                b.append("</ol>");
                break;
            }
            case "listItem":
                b.append("<li>");
                kids(n, b);
                b.append("</li>");
                break;
            case "blockquote":
                // Quote box colour and shape from the Problem Editor (unknown names are ignored).
                b.append("<blockquote");
                if (BOX_TONES.contains(a.optString("tone"))) b.append(" data-tone=\"").append(a.optString("tone")).append('"');
                if (BOX_SHAPES.contains(a.optString("shape"))) b.append(" data-shape=\"").append(a.optString("shape")).append('"');
                b.append('>');
                kids(n, b);
                b.append("</blockquote>");
                break;
            case "hardBreak":
                b.append("<br>");
                break;
            case "horizontalRule":
                b.append("<hr>");
                break;
            case "codeBlock":
                code(plainText(n), a.optString("language"), true, b);
                break;
            case "image": {
                String id = a.optString("assetId");
                if (!ASSET_ID.matcher(id).matches()) break;
                int w = a.optInt("width", 0);
                String title = a.optString("title", "");
                b.append("<figure class=\"doc-figure\"><img src=\"").append(ASSET_URL).append(id).append("\" alt=\"").append(escape(a.optString("alt", ""))).append('"');
                if (w > 0) b.append(" style=\"width:").append(Math.min(w, 2000)).append("px\"");
                b.append('>');
                if (!title.isEmpty()) b.append("<figcaption>").append(escape(title)).append("</figcaption>");
                b.append("</figure>");
                break;
            }
            case "table":
                b.append("<div class=\"doc-table-wrap\"><table><tbody>");
                kids(n, b);
                b.append("</tbody></table></div>");
                break;
            case "tableRow":
                b.append("<tr>");
                kids(n, b);
                b.append("</tr>");
                break;
            case "tableCell":
            case "tableHeader": {
                String tag = "tableHeader".equals(n.optString("type")) ? "th" : "td";
                b.append('<').append(tag);
                if (a.optInt("colspan", 1) > 1) b.append(" colspan=\"").append(a.optInt("colspan")).append('"');
                if (a.optInt("rowspan", 1) > 1) b.append(" rowspan=\"").append(a.optInt("rowspan")).append('"');
                String bg = a.optString("backgroundColor", "");
                if (!bg.isEmpty() && SAFE_COLOR.matcher(bg).matches()) b.append(" style=\"background:").append(bg).append('"');
                b.append('>');
                kids(n, b);
                b.append("</").append(tag).append('>');
                break;
            }
            case "mathInline":
                b.append("<span class=\"math-inline\" data-latex=\"").append(escape(a.optString("latex"))).append("\">").append(escape(a.optString("latex"))).append("</span>");
                break;
            case "mathBlock":
                b.append("<div class=\"math-block\" data-latex=\"").append(escape(a.optString("latex"))).append("\">").append(escape(a.optString("latex"))).append("</div>");
                break;
            default:
                break;
        }
    }

    private static void text(JSONObject n, StringBuilder b) {
        String el = escape(n.optString("text"));
        JSONArray marks = n.optJSONArray("marks");
        for (int i = 0; marks != null && i < marks.length(); i++) {
            JSONObject m = marks.optJSONObject(i);
            if (m == null) continue;
            JSONObject a = m.optJSONObject("attrs");
            if (a == null) a = new JSONObject();
            switch (m.optString("type")) {
                case "bold": el = "<strong>" + el + "</strong>"; break;
                case "italic": el = "<em>" + el + "</em>"; break;
                case "underline": el = "<u>" + el + "</u>"; break;
                case "strike": el = "<s>" + el + "</s>"; break;
                case "code": el = "<code>" + el + "</code>"; break;
                case "subscript": el = "<sub>" + el + "</sub>"; break;
                case "superscript": el = "<sup>" + el + "</sup>"; break;
                case "highlight": {
                    String c = a.optString("color", "");
                    el = (!c.isEmpty() && SAFE_COLOR.matcher(c).matches() ? "<mark style=\"background:" + c + "\">" : "<mark>") + el + "</mark>";
                    break;
                }
                case "textStyle": {
                    StringBuilder st = new StringBuilder();
                    String c = a.optString("color", "");
                    String f = a.optString("fontFamily", "");
                    String s = a.optString("fontSize", "");
                    if (SAFE_COLOR.matcher(c).matches()) st.append("color:").append(c).append(';');
                    if (SAFE_FONT.matcher(f).matches()) st.append("font-family:").append(escape(f)).append(';');
                    if (SAFE_SIZE.matcher(s).matches()) st.append("font-size:").append(s).append(';');
                    el = (st.length() > 0 ? "<span style=\"" + st + "\">" : "<span>") + el + "</span>";
                    break;
                }
                case "link": {
                    String href = a.optString("href", "");
                    if (HTTP.matcher(href).matches()) el = "<a href=\"" + escape(href) + "\">" + el + "</a>";
                    break;
                }
                default:
                    break;
            }
        }
        b.append(el);
    }

    /** A code listing with line numbers (also used for code materials). */
    public static void code(String source, String language, boolean lineNumbers, StringBuilder b) {
        String label = language == null || language.isEmpty() || "text".equals(language) ? "" : language.toUpperCase(java.util.Locale.ROOT);
        b.append("<div class=\"code-block\">");
        if (!label.isEmpty()) b.append("<div class=\"code-lang\">").append(escape(label)).append("</div>");
        b.append("<pre><code>");
        String[] lines = source.split("\n", -1);
        for (int i = 0; i < lines.length; i++) {
            if (lineNumbers) b.append("<span class=\"ln\">").append(i + 1).append("</span>");
            b.append(escape(lines[i]));
            if (i < lines.length - 1) b.append('\n');
        }
        b.append("</code></pre></div>");
    }

    /** A complete page for the reader WebView: styles, content and the KaTeX hook. */
    public static String page(String bodyHtml, int fontPercent, boolean dark) {
        return "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src pe-asset: file: data:; media-src pe-asset:; style-src file: 'unsafe-inline'; font-src file:; script-src file:\">"
            + "<link rel=\"stylesheet\" href=\"file:///android_asset/reader/katex/katex.min.css\"><link rel=\"stylesheet\" href=\"file:///android_asset/reader/reader.css\">"
            + "</head><body class=\"" + (dark ? "dark" : "light") + "\" style=\"font-size:" + Math.max(70, Math.min(200, fontPercent)) + "%\">"
            + "<article class=\"doc\">" + bodyHtml + "</article>"
            + "<script src=\"file:///android_asset/reader/katex/katex.min.js\"></script><script src=\"file:///android_asset/reader/reader.js\"></script>"
            + "</body></html>";
    }
}
