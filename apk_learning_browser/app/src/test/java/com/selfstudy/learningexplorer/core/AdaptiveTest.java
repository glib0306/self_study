package com.selfstudy.learningexplorer.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Adaptive practice: the same vector as the Windows Learning Explorer self-test (shared/adaptive.ts). */
public class AdaptiveTest {
    private static String at(int s) {
        return "2026-01-01T00:00:0" + s + "Z";
    }

    private static Adaptive.Model vectorModel() {
        List<Adaptive.Answer> a = new ArrayList<>();
        a.add(new Adaptive.Answer("s1", "q1", 1, at(1)));
        a.add(new Adaptive.Answer("s1", "q2", 0, at(2)));
        a.add(new Adaptive.Answer("s2", "q1", 0, at(3)));
        a.add(new Adaptive.Answer("s2", "q2", 0.5, at(4)));
        a.add(new Adaptive.Answer("s1", "q1", 0, at(5)));
        // Same time: ordered by student, so the result does not depend on the database order.
        a.add(new Adaptive.Answer("s2", "q3", 1, at(6)));
        a.add(new Adaptive.Answer("s1", "q3", 1, at(6)));
        Map<String, String> labels = new HashMap<>();
        labels.put("q1", "easy");
        labels.put("q2", "hard");
        labels.put("q3", "medium");
        return Adaptive.build(a, labels);
    }

    @Test
    public void estimatesMatchTheWindowsVector() {
        Adaptive.Model m = vectorModel();
        assertEquals(0.4232126916854606, m.ability("s1"), 1e-12);
        assertEquals(0.023536704692321664, m.ability("s2"), 1e-12);
        assertEquals(-0.5255495329373808, m.difficulty.get("q1"), 1e-12);
        assertEquals(0.95216350136465, m.difficulty.get("q2"), 1e-12);
        assertEquals(-0.9619725476349534, m.difficulty.get("q3"), 1e-12);
        assertEquals(2, (int) m.questionAnswers.get("q1"));
    }

    @Test
    public void rankingRecommendsTheQuestionClosestToTheTarget() {
        Map<String, String> labels = new HashMap<>();
        labels.put("q4", "hard");
        Map<String, Double> best = new HashMap<>();
        best.put("q1", 1.0);
        Adaptive.Ranking r = Adaptive.rank(vectorModel(), "s1", Arrays.asList("q1", "q2", "q3", "q4"), labels, best);
        assertEquals(Arrays.asList("q3", "q2", "q4", "q1"), r.order);
        assertTrue(r.hints.get("q3").recommended);
        assertEquals(0.8, r.hints.get("q3").expected, 1e-12);
        assertEquals("hard", r.hints.get("q2").fit);
        assertTrue(r.hints.get("q1").mastered);
        assertFalse(r.hints.get("q1").recommended);
    }
}
