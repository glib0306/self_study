package com.selfstudy.learningexplorer.core;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Learning-score rules (SRS 6.3), the same fields, values and formulas as the
 * Windows Learning Explorer (shared/browser.ts DEFAULT_SCORE_RULES,
 * electron/services/scoreEngine.ts). The rules are fixed: nobody can change
 * them on the device. The score can fall to -100; at 0 or less studying is locked
 * until a score code ({@link ScoreCode}) from the license administrator adds
 * points.
 */
public final class ScoreRules {
    public static final int INITIAL_SCORE = 500;

    public int minScore = -100;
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
}
