package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Deterministic orderings identical to problem_editor/shared/shuffle.ts, so a
 * matching question shows its items in the same order on every device and
 * the jigsaw starts from the same arrangement.
 */
public final class Shuffle {
    private Shuffle() {}

    public static <T> List<T> seeded(List<T> items, String seed) {
        int h = (int) 2166136261L;
        for (int i = 0; i < seed.length(); i++) h = (h ^ seed.charAt(i)) * 16777619;
        List<T> out = new ArrayList<>(items);
        for (int i = out.size() - 1; i > 0; i--) {
            h = (h ^ (h >>> 15)) * (int) 2246822507L;
            int j = (int) (Math.abs((long) h) % (i + 1));
            Collections.swap(out, i, j);
        }
        return out;
    }

    /** A right-hand matching item: its scorer key (pair id or "distractor:i") and text. */
    public static final class Item {
        public final String key;
        public final String text;

        Item(String key, String text) {
            this.key = key;
            this.text = text;
        }
    }

    public static List<Item> matchingItems(JSONObject question) {
        JSONObject spec = question.optJSONObject("spec");
        List<Item> items = new ArrayList<>();
        if (spec == null || !"matching".equals(spec.optString("type"))) return items;
        JSONArray pairs = spec.optJSONArray("pairs");
        for (int i = 0; pairs != null && i < pairs.length(); i++) items.add(new Item(pairs.optJSONObject(i).optString("id"), pairs.optJSONObject(i).optString("right")));
        JSONArray d = spec.optJSONArray("distractors");
        for (int i = 0; d != null && i < d.length(); i++) items.add(new Item("distractor:" + i, d.optString(i)));
        return seeded(items, question.optString("id") + "|m");
    }

    /** Initial jigsaw placement: shuffled, never already solved. */
    public static int[] initialJigsaw(String questionId, int pieces) {
        List<Integer> base = new ArrayList<>();
        for (int i = 0; i < pieces; i++) base.add(i);
        List<Integer> order = seeded(base, questionId + "|j");
        boolean solved = true;
        for (int i = 0; i < pieces; i++) if (order.get(i) != i) solved = false;
        if (pieces > 1 && solved) Collections.reverse(order);
        int[] out = new int[pieces];
        for (int i = 0; i < pieces; i++) out[i] = order.get(i);
        return out;
    }
}
