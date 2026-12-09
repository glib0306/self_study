package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Examination scoring engine: a line-by-line port of
 * problem_editor/shared/scoring.ts. Questions, specs and responses stay in
 * their JSON form (as stored in the .pau course document). The unit tests run
 * the editor's scoring fixtures and whole-assessment results produced by the
 * TypeScript scorer through this class.
 *
 * Responses use the scorer form:
 *   single_choice {optionId}, multiple_choice {optionIds}, fill_blank {answers},
 *   matching {matches: leftPairId -> pairId | "distractor:i"},
 *   figure_selection {regionIds}, audio_listening {optionIds, text}, jigsaw {placement}.
 */
public final class Scoring {
    private static final double EPSILON = 1e-9;
    public static final double STRONG_PERCENT = 80;
    public static final double WEAK_PERCENT = 50;

    private Scoring() {}

    public static double round2(double v) {
        return Math.floor(v * 100 + EPSILON + 0.5) / 100;
    }

    private static double clamp01(double v) {
        if (Double.isNaN(v) || Double.isInfinite(v) || v < 0) return 0;
        return v > 1 ? 1 : v;
    }

    public static String normalizeText(String value, boolean caseSensitive) {
        String collapsed = (value == null ? "" : value).trim().replaceAll("\\s+", " ");
        return caseSensitive ? collapsed : collapsed.toLowerCase(java.util.Locale.ROOT);
    }

    static List<String> strings(JSONArray a) {
        List<String> out = new ArrayList<>();
        if (a == null) return out;
        for (int i = 0; i < a.length(); i++) {
            Object v = a.opt(i);
            if (v instanceof String) out.add((String) v);
        }
        return out;
    }

    static final class Raw {
        final double fraction;
        final boolean exact;

        Raw(double fraction, boolean exact) {
            this.fraction = fraction;
            this.exact = exact;
        }
    }

    private static Raw setFraction(List<String> correctIds, List<String> selectedIds) {
        Set<String> correct = new HashSet<>(correctIds);
        Set<String> selected = new HashSet<>(selectedIds);
        int hits = 0;
        int wrong = 0;
        for (String id : selected) {
            if (correct.contains(id)) hits++;
            else wrong++;
        }
        boolean exact = hits == correct.size() && wrong == 0;
        if (correct.isEmpty()) return new Raw(selected.isEmpty() ? 1 : 0, exact);
        return new Raw(clamp01((hits - wrong) / (double) correct.size()), exact);
    }

    private static boolean textMatches(String answer, List<String> accepted, boolean caseSensitive) {
        String given = normalizeText(answer, caseSensitive);
        if (given.isEmpty()) return false;
        for (String a : accepted) if (normalizeText(a, caseSensitive).equals(given)) return true;
        return false;
    }

    public static boolean isAnswered(JSONObject r) {
        if (r == null) return false;
        switch (r.optString("type")) {
            case "single_choice":
                return r.has("optionId") && !r.isNull("optionId");
            case "multiple_choice":
                return strings(r.optJSONArray("optionIds")).size() > 0;
            case "fill_blank": {
                JSONObject a = r.optJSONObject("answers");
                if (a == null) return false;
                JSONArray names = a.names();
                for (int i = 0; names != null && i < names.length(); i++)
                    if (!normalizeText(a.optString(names.optString(i), ""), true).isEmpty()) return true;
                return false;
            }
            case "matching": {
                JSONObject m = r.optJSONObject("matches");
                return m != null && m.length() > 0;
            }
            case "figure_selection":
                return strings(r.optJSONArray("regionIds")).size() > 0;
            case "audio_listening":
                return strings(r.optJSONArray("optionIds")).size() > 0 || !normalizeText(r.optString("text", ""), true).isEmpty();
            case "jigsaw": {
                JSONArray p = r.optJSONArray("placement");
                return p != null && p.length() > 0;
            }
            default:
                return false;
        }
    }

    /** Raw fraction for a response, before the scoring mode is applied. */
    static Raw rawFraction(JSONObject spec, JSONObject response) {
        String type = spec.optString("type");
        if (response == null || !type.equals(response.optString("type"))) return new Raw(0, false);
        switch (type) {
            case "single_choice": {
                String chosen = response.isNull("optionId") ? null : response.optString("optionId", null);
                String correct = spec.isNull("correctOptionId") ? null : spec.optString("correctOptionId", null);
                boolean ok = chosen != null && chosen.equals(correct);
                return new Raw(ok ? 1 : 0, ok);
            }
            case "multiple_choice":
                return setFraction(strings(spec.optJSONArray("correctOptionIds")), strings(response.optJSONArray("optionIds")));
            case "figure_selection": {
                List<String> correct = new ArrayList<>();
                JSONArray regions = spec.optJSONArray("regions");
                for (int i = 0; regions != null && i < regions.length(); i++) {
                    JSONObject r = regions.optJSONObject(i);
                    if (r != null && r.optBoolean("correct")) correct.add(r.optString("id"));
                }
                return setFraction(correct, strings(response.optJSONArray("regionIds")));
            }
            case "fill_blank": {
                JSONArray blanks = spec.optJSONArray("blanks");
                if (blanks == null || blanks.length() == 0) return new Raw(0, false);
                JSONObject answers = response.optJSONObject("answers");
                int ok = 0;
                for (int i = 0; i < blanks.length(); i++) {
                    JSONObject b = blanks.optJSONObject(i);
                    String given = answers == null ? "" : answers.optString(b.optString("id"), "");
                    if (textMatches(given, strings(b.optJSONArray("acceptedAnswers")), b.optBoolean("caseSensitive"))) ok++;
                }
                return new Raw(ok / (double) blanks.length(), ok == blanks.length());
            }
            case "matching": {
                JSONArray pairs = spec.optJSONArray("pairs");
                if (pairs == null || pairs.length() == 0) return new Raw(0, false);
                JSONObject matches = response.optJSONObject("matches");
                int ok = 0;
                for (int i = 0; i < pairs.length(); i++) {
                    String id = pairs.optJSONObject(i).optString("id");
                    if (matches != null && id.equals(matches.optString(id, null))) ok++;
                }
                return new Raw(ok / (double) pairs.length(), ok == pairs.length());
            }
            case "audio_listening": {
                String mode = spec.optString("answerMode");
                List<String> chosen = strings(response.optJSONArray("optionIds"));
                List<String> correct = strings(spec.optJSONArray("correctOptionIds"));
                if ("text".equals(mode)) {
                    boolean ok = textMatches(response.optString("text", ""), strings(spec.optJSONArray("acceptedAnswers")), spec.optBoolean("caseSensitive"));
                    return new Raw(ok ? 1 : 0, ok);
                }
                if ("single_choice".equals(mode)) {
                    boolean ok = chosen.size() == 1 && correct.contains(chosen.get(0));
                    return new Raw(ok ? 1 : 0, ok);
                }
                return setFraction(correct, chosen);
            }
            case "jigsaw": {
                int total = spec.optInt("rows") * spec.optInt("cols");
                if (total <= 0) return new Raw(0, false);
                JSONArray p = response.optJSONArray("placement");
                int ok = 0;
                for (int i = 0; i < total; i++) if (p != null && i < p.length() && p.optInt(i, -1) == i && !p.isNull(i)) ok++;
                return new Raw(ok / (double) total, ok == total);
            }
            default:
                return new Raw(0, false);
        }
    }

    public static final class QuestionResult {
        public String questionId;
        public String type;
        public String categoryId;
        public List<String> sectionIds;
        public double weight;
        public double fraction;
        public double earned;
        public boolean correct;
        public boolean answered;
    }

    public static QuestionResult scoreQuestion(JSONObject question, JSONObject response) {
        JSONObject spec = question.optJSONObject("spec");
        Raw raw = rawFraction(spec == null ? new JSONObject() : spec, response);
        double fraction = "all_or_nothing".equals(question.optString("scoringMode")) ? (raw.exact ? 1 : 0) : clamp01(raw.fraction);
        QuestionResult r = new QuestionResult();
        r.questionId = question.optString("id");
        r.type = question.optString("type");
        r.categoryId = question.isNull("categoryId") ? null : question.optString("categoryId", null);
        List<String> related = strings(question.optJSONArray("relatedSectionIds"));
        r.sectionIds = related.isEmpty() ? Collections.singletonList(question.optString("sectionId")) : related;
        r.weight = question.optDouble("weight", 0);
        r.fraction = round2(fraction);
        r.earned = round2(r.weight * fraction);
        r.correct = raw.exact;
        r.answered = isAnswered(response);
        return r;
    }

    public static final class Area {
        public String id;
        public String name;
        public double earned;
        public double max;
        public double percent;
        /** strong | average | weak */
        public String level;
        public int questionCount;
    }

    public static final class Result {
        public double totalEarned;
        public double totalMax;
        public double percent;
        public List<QuestionResult> questionResults = new ArrayList<>();
        public List<Area> byCategory = new ArrayList<>();
        public List<Area> bySection = new ArrayList<>();
        public List<String> strongAreas = new ArrayList<>();
        public List<String> weakAreas = new ArrayList<>();
        public List<String> sectionsToReview = new ArrayList<>();
        // Assessment level
        public double scaledScore;
        public double totalScore;
        public double passingScore;
        public boolean passed;
        public double methodPercent;
    }

    private static String level(double percent) {
        if (percent >= STRONG_PERCENT) return "strong";
        if (percent < WEAK_PERCENT) return "weak";
        return "average";
    }

    private interface Keys {
        List<String> of(QuestionResult r);
    }

    private static List<Area> aggregate(List<QuestionResult> results, Keys keys, Map<String, String> names, String fallback) {
        Map<String, double[]> map = new LinkedHashMap<>();
        for (QuestionResult r : results)
            for (String k : keys.of(r)) {
                double[] acc = map.get(k);
                if (acc == null) map.put(k, acc = new double[3]);
                acc[0] += r.earned;
                acc[1] += r.weight;
                acc[2] += 1;
            }
        List<Area> out = new ArrayList<>();
        for (Map.Entry<String, double[]> e : map.entrySet()) {
            Area a = new Area();
            double[] acc = e.getValue();
            a.id = e.getKey();
            a.name = names.containsKey(a.id) ? names.get(a.id) : fallback == null ? a.id : fallback;
            a.percent = acc[1] > 0 ? round2(acc[0] / acc[1] * 100) : 0;
            a.earned = round2(acc[0]);
            a.max = round2(acc[1]);
            a.level = level(a.percent);
            a.questionCount = (int) acc[2];
            out.add(a);
        }
        Collections.sort(out, (x, y) -> {
            int c = Double.compare(y.percent, x.percent);
            if (c != 0) return c;
            int ci = x.name.compareToIgnoreCase(y.name);
            return ci != 0 ? ci : x.name.compareTo(y.name);
        });
        return out;
    }

    public static final String UNCATEGORIZED = "uncategorized";

    public static Result scoreExam(List<JSONObject> questions, JSONObject responses, JSONArray categories, Map<String, String> sectionTitles) {
        Result res = new Result();
        double earned = 0;
        double max = 0;
        for (JSONObject q : questions) {
            QuestionResult r = scoreQuestion(q, responses == null ? null : responses.optJSONObject(q.optString("id")));
            res.questionResults.add(r);
            earned += r.earned;
            max += r.weight;
        }
        res.totalEarned = round2(earned);
        res.totalMax = round2(max);
        Map<String, String> catNames = new HashMap<>();
        for (int i = 0; categories != null && i < categories.length(); i++) {
            JSONObject c = categories.optJSONObject(i);
            catNames.put(c.optString("id"), c.optString("name"));
        }
        res.byCategory = aggregate(res.questionResults, r -> Collections.singletonList(r.categoryId == null ? UNCATEGORIZED : r.categoryId), catNames, "Uncategorized");
        res.bySection = aggregate(res.questionResults, r -> r.sectionIds, sectionTitles, null);
        res.percent = res.totalMax > 0 ? round2(res.totalEarned / res.totalMax * 100) : 0;
        for (Area a : res.byCategory) {
            if ("strong".equals(a.level)) res.strongAreas.add(a.name);
            if ("weak".equals(a.level)) res.weakAreas.add(a.name);
        }
        for (Area a : res.bySection) if (!"strong".equals(a.level)) res.sectionsToReview.add(a.name);
        return res;
    }

    /** Scores an assessment by its scoring method (weight, category, comprehensive). */
    public static Result scoreAssessment(JSONObject assessment, List<JSONObject> questions, JSONObject responses, JSONArray categories, Map<String, String> sectionTitles) {
        Map<String, JSONObject> byId = new HashMap<>();
        for (JSONObject q : questions) byId.put(q.optString("id"), q);
        List<JSONObject> selected = new ArrayList<>();
        for (String id : strings(assessment.optJSONArray("questionIds"))) if (byId.containsKey(id)) selected.add(byId.get(id));
        Result exam = scoreExam(selected, responses, categories, sectionTitles);

        double categoryPercent = exam.percent;
        JSONArray weights = assessment.optJSONArray("categoryWeights");
        double sum = 0;
        double weightSum = 0;
        for (int i = 0; weights != null && i < weights.length(); i++) {
            JSONObject w = weights.optJSONObject(i);
            if (!w.optBoolean("enabled") || w.optDouble("weight", 0) <= 0) continue;
            for (Area a : exam.byCategory)
                if (a.id.equals(w.optString("categoryId")) && a.max > 0) {
                    sum += a.percent * w.optDouble("weight");
                    weightSum += w.optDouble("weight");
                }
        }
        if (weightSum > 0) categoryPercent = sum / weightSum;
        String method = assessment.optString("scoringMethod", "weight");
        double methodPercent = exam.percent;
        if ("category".equals(method)) methodPercent = categoryPercent;
        else if ("comprehensive".equals(method)) methodPercent = (exam.percent + categoryPercent) / 2;
        exam.methodPercent = round2(methodPercent);
        exam.totalScore = assessment.optDouble("totalScore", 100);
        exam.passingScore = assessment.optDouble("passingScore", 60);
        exam.scaledScore = round2(exam.methodPercent / 100 * exam.totalScore);
        exam.passed = exam.scaledScore + EPSILON >= exam.passingScore;
        return exam;
    }
}
