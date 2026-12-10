package com.selfstudy.learningexplorer.core;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** Section documents from the Problem Editor rendered for the reader. */
public class DocHtmlTest {
    private static String box(String attrs) throws Exception {
        return DocHtml.render(new JSONObject("{\"type\":\"doc\",\"content\":[{\"type\":\"blockquote\"" + attrs
            + ",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"Tip\"}]}]}]}"));
    }

    @Test
    public void quoteBoxesKeepTheirColourAndShape() throws Exception {
        String html = box(",\"attrs\":{\"tone\":\"green\",\"shape\":\"rounded\"}");
        assertTrue(html, html.contains("<blockquote data-tone=\"green\" data-shape=\"rounded\">"));
        assertTrue(box("").contains("<blockquote>"));
        // Unknown names (or anything that could break out of the attribute) are left out.
        String bad = box(",\"attrs\":{\"tone\":\"\\\" onclick=\\\"x\",\"shape\":\"triangle\"}");
        assertTrue(bad, bad.contains("<blockquote>"));
        assertFalse(bad.contains("onclick"));
    }
}
