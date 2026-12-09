package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/** The Java scorer, shuffles and score rules give the same results as the TypeScript reference. */
public class ScoringTest {
    private static final double D = 1e-9;

    @Test
    public void editorScoringCases() throws Exception {
        JSONArray cases = Fixtures.arr("scoring-cases.json");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            JSONObject q = new JSONObject().put("id", "q1").put("sectionId", "s1").put("type", c.getJSONObject("spec").getString("type"))
                .put("weight", c.getDouble("weight")).put("categoryId", "cat-math").put("scoringMode", c.getString("scoringMode"))
                .put("relatedSectionIds", new JSONArray().put("s1")).put("spec", c.getJSONObject("spec"));
            Scoring.QuestionResult r = Scoring.scoreQuestion(q, c.getJSONObject("response"));
            assertEquals(c.getString("name"), c.getDouble("expectedEarned"), r.earned, D);
        }
    }

    private static void assertAreas(JSONArray expected, List<Scoring.Area> actual) throws Exception {
        assertEquals(expected.length(), actual.size());
        for (int i = 0; i < expected.length(); i++) {
            JSONObject e = expected.getJSONObject(i);
            Scoring.Area a = actual.get(i);
            assertEquals(e.getString("id"), a.id);
            assertEquals(e.getString("name"), a.name);
            assertEquals(e.getDouble("percent"), a.percent, D);
            assertEquals(e.getDouble("earned"), a.earned, D);
            assertEquals(e.getString("level"), a.level);
        }
    }

    @Test
    public void wholeAssessmentsMatchReference() throws Exception {
        JSONObject f = Fixtures.obj("exam-cases.json");
        List<JSONObject> questions = new ArrayList<>();
        JSONArray qs = f.getJSONArray("questions");
        for (int i = 0; i < qs.length(); i++) questions.add(qs.getJSONObject(i));
        Map<String, String> titles = new HashMap<>();
        JSONObject t = f.getJSONObject("sectionTitles");
        for (java.util.Iterator<String> it = t.keys(); it.hasNext(); ) {
            String k = it.next();
            titles.put(k, t.getString(k));
        }
        JSONArray cases = f.getJSONArray("cases");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            JSONObject a = c.has("assessment") ? c.getJSONObject("assessment") : f.getJSONObject("assessment");
            Scoring.Result r = Scoring.scoreAssessment(a, questions, c.getJSONObject("responses"), f.getJSONArray("categories"), titles);
            JSONObject e = c.getJSONObject("result");
            String name = "case " + i;
            assertEquals(name, e.getDouble("totalEarned"), r.totalEarned, D);
            assertEquals(name, e.getDouble("percent"), r.percent, D);
            assertEquals(name, e.getDouble("methodPercent"), r.methodPercent, D);
            assertEquals(name, e.getDouble("scaledScore"), r.scaledScore, D);
            assertEquals(name, e.getBoolean("passed"), r.passed);
            assertAreas(e.getJSONArray("byCategory"), r.byCategory);
            assertAreas(e.getJSONArray("bySection"), r.bySection);
            assertEquals(name, e.getJSONArray("sectionsToReview").toString(), new JSONArray(r.sectionsToReview).toString());
            JSONArray qr = e.getJSONArray("questionResults");
            for (int k = 0; k < qr.length(); k++) {
                assertEquals(name, qr.getJSONObject(k).getDouble("earned"), r.questionResults.get(k).earned, D);
                assertEquals(name, qr.getJSONObject(k).getBoolean("answered"), r.questionResults.get(k).answered);
            }
        }
    }

    @Test
    public void shufflesMatchReference() throws Exception {
        JSONObject f = Fixtures.obj("shuffle.json");
        JSONArray s = f.getJSONArray("shuffles");
        for (int i = 0; i < s.length(); i++) {
            List<Integer> base = new ArrayList<>();
            for (int k = 0; k < 10; k++) base.add(k);
            assertEquals(s.getJSONObject(i).getJSONArray("out").toString(), new JSONArray(Shuffle.seeded(base, s.getJSONObject(i).getString("seed"))).toString());
        }
        JSONArray j = f.getJSONArray("jigsaw");
        for (int i = 0; i < j.length(); i++) {
            int[] out = Shuffle.initialJigsaw(j.getJSONObject(i).getString("id"), j.getJSONObject(i).getInt("n"));
            JSONArray a = new JSONArray();
            for (int v : out) a.put(v);
            assertEquals(j.getJSONObject(i).getJSONArray("out").toString(), a.toString());
        }
        JSONObject m = f.getJSONObject("matching");
        List<Shuffle.Item> items = Shuffle.matchingItems(m.getJSONObject("question"));
        JSONArray e = m.getJSONArray("items");
        assertEquals(e.length(), items.size());
        for (int i = 0; i < e.length(); i++) {
            assertEquals(e.getJSONObject(i).getString("key"), items.get(i).key);
            assertEquals(e.getJSONObject(i).getString("text"), items.get(i).text);
        }
    }

    @Test
    public void scoreRules() throws Exception {
        JSONObject f = Fixtures.obj("score-rules.json");
        ScoreRules r = ScoreRules.defaults();
        assertEquals(f.getJSONObject("rules").toString().length() > 0, true);
        JSONObject def = f.getJSONObject("rules");
        assertEquals(def.getInt("sectionCompleted"), r.sectionCompleted);
        assertEquals(def.getDouble("examPercentFactor"), r.examPercentFactor, D);
        JSONArray exam = f.getJSONArray("exam");
        for (int i = 0; i < exam.length(); i++) {
            JSONObject c = exam.getJSONObject(i);
            assertEquals(c.toString(), c.getInt("points"), r.examPoints(c.getDouble("percent"), c.getBoolean("passed"), c.getDouble("passing")));
        }
        assertEquals(500, ScoreRules.INITIAL_SCORE);
        assertEquals(1000, r.clamp(5000));
        try {
            ScoreRules.validate(new JSONObject().put("minScore", 900).put("maxScore", 100), r);
            fail("min > max accepted");
        } catch (UserException expected) {
            // ok
        }
        try {
            ScoreRules.validate(new JSONObject().put("minScore", 600), r);
            fail("range without 500 accepted");
        } catch (UserException expected) {
            // ok
        }
        assertEquals(7, ScoreRules.validate(new JSONObject().put("sectionCompleted", 7), r).sectionCompleted);
    }

    @Test
    public void faceEnrollment() throws Exception {
        double[] a = new double[FaceMatch.LENGTH];
        double[] b = new double[FaceMatch.LENGTH];
        for (int i = 0; i < a.length; i++) {
            a[i] = Math.sin(i) * 0.1;
            b[i] = a[i] + 0.001;
        }
        double[] mean = FaceMatch.enroll(new double[][] {a, b, a});
        assertTrue(FaceMatch.distance(mean, a) < 0.01);
        double[] far = new double[FaceMatch.LENGTH];
        for (int i = 0; i < far.length; i++) far[i] = 0.2;
        try {
            FaceMatch.enroll(new double[][] {a, far});
            fail("different faces accepted as one");
        } catch (UserException expected) {
            // ok
        }
    }
}
