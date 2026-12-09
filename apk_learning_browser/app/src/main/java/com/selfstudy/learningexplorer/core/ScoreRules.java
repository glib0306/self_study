package com.selfstudy.learningexplorer.core;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Configurable learning-score rules (SRS 6.3), the same fields, defaults,
 * limits and formulas as the Windows Learning Browser
 * (shared/browser.ts DEFAULT_SCORE_RULES, electron/services/scoreEngine.ts).
 */
public final class ScoreRules {
    public static final int INITIAL_SCORE = 500;

    public int minScore = 0;
    public int maxScore = 1000;
    public int sectionCompleted = 5;
    public int practiceCorrect = 2;
    public int practiceWrong = -1;
    public int examPassed = 20;
    public int examFailed = -10;
    public int examPerfect = 10;
    /** Extra points per percentage point above (or below) the passing percentage; 0 = off. */
    public double examPercentFactor = 0.5;
    /** Only the first practice attempt / first exam attempt changes the score. */
    public boolean firstAttemptOnly = true;

    public static ScoreRules defaults() {
        return new ScoreRules();
    }

    public int clamp(int value) {
        return Math.max(minScore, Math.min(maxScore, value));
    }

    /** Points for a submitted examination. */
    public int examPoints(double percent, boolean passed, double passingPercent) {
        int pts = passed ? examPassed : examFailed;
        if (percent >= 100 - 1e-9) pts += examPerfect;
        if (examPercentFactor > 0) pts += (int) Math.floor((percent - passingPercent) * examPercentFactor + 0.5);
        return pts;
    }

    public int practicePoints(boolean correct) {
        return correct ? practiceCorrect : practiceWrong;
    }

    public JSONObject toJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("minScore", minScore).put("maxScore", maxScore).put("sectionCompleted", sectionCompleted).put("practiceCorrect", practiceCorrect)
                .put("practiceWrong", practiceWrong).put("examPassed", examPassed).put("examFailed", examFailed).put("examPerfect", examPerfect)
                .put("examPercentFactor", examPercentFactor).put("firstAttemptOnly", firstAttemptOnly);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return o;
    }

    private static int intIn(JSONObject o, String k, int def, int lo, int hi) throws UserException {
        if (!o.has(k)) return def;
        double v = o.optDouble(k, Double.NaN);
        if (Double.isNaN(v) || Double.isInfinite(v) || v < lo || v > hi) throw new UserException("Score rule \"" + k + "\" must be between " + lo + " and " + hi + ".");
        return (int) Math.floor(v + 0.5);
    }

    /** Validates a rule set; missing fields keep the values of {@code base}. */
    public static ScoreRules validate(JSONObject o, ScoreRules base) throws UserException {
        ScoreRules r = new ScoreRules();
        r.minScore = intIn(o, "minScore", base.minScore, 0, 100000);
        r.maxScore = intIn(o, "maxScore", base.maxScore, 1, 100000);
        r.sectionCompleted = intIn(o, "sectionCompleted", base.sectionCompleted, -1000, 1000);
        r.practiceCorrect = intIn(o, "practiceCorrect", base.practiceCorrect, -1000, 1000);
        r.practiceWrong = intIn(o, "practiceWrong", base.practiceWrong, -1000, 1000);
        r.examPassed = intIn(o, "examPassed", base.examPassed, -1000, 1000);
        r.examFailed = intIn(o, "examFailed", base.examFailed, -1000, 1000);
        r.examPerfect = intIn(o, "examPerfect", base.examPerfect, -1000, 1000);
        if (o.has("examPercentFactor")) {
            double f = o.optDouble("examPercentFactor", Double.NaN);
            if (Double.isNaN(f) || f < 0 || f > 100) throw new UserException("Score rule \"examPercentFactor\" must be between 0 and 100.");
            r.examPercentFactor = Math.floor(f * 100 + 0.5) / 100;
        } else r.examPercentFactor = base.examPercentFactor;
        if (o.has("firstAttemptOnly")) {
            Object v = o.opt("firstAttemptOnly");
            if (!(v instanceof Boolean)) throw new UserException("Invalid score rule firstAttemptOnly.");
            r.firstAttemptOnly = (Boolean) v;
        } else r.firstAttemptOnly = base.firstAttemptOnly;
        if (r.minScore >= r.maxScore) throw new UserException("The minimum score must be lower than the maximum score.");
        if (r.minScore > INITIAL_SCORE || r.maxScore < INITIAL_SCORE) throw new UserException("The score range must include the initial score of 500 points.");
        return r;
    }

    public static ScoreRules fromJson(String json) {
        if (json == null) return defaults();
        try {
            return validate(new JSONObject(json), defaults());
        } catch (Exception e) {
            return defaults();
        }
    }
}
