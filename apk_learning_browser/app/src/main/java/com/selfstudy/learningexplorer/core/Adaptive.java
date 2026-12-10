package com.selfstudy.learningexplorer.core;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Adaptive practice: the Java mirror of the Windows Learning Explorer's
 * shared/adaptive.ts (same formulas, same order, same results).
 *
 * An Elo-style model of learner ability and item difficulty (Pelánek, 2016),
 * estimated offline from the answers recorded on this device: every student's
 * first answer to each question, in practice or in a submitted assessment,
 * in time order.
 *
 *   P(correct) = 1 / (1 + exp(-(theta_s - d_q)))
 *   theta_s   += U(n_s) * (r - P)
 *   d_q       -= U(n_q) * (r - P)
 *   U(n)       = ALPHA / (1 + BETA * n)
 *
 * The estimates only choose and label practice questions; the learning score
 * stays the one visible measure of progress.
 */
public final class Adaptive {
    public static final double ALPHA = 1;
    public static final double BETA = 0.05;
    public static final double TARGET = 0.75;

    private Adaptive() {}

    public static final class Answer {
        public final String studentId;
        public final String questionId;
        public final double fraction;
        public final String at;

        public Answer(String studentId, String questionId, double fraction, String at) {
            this.studentId = studentId == null ? "" : studentId;
            this.questionId = questionId == null ? "" : questionId;
            this.fraction = fraction;
            this.at = at == null ? "" : at;
        }
    }

    public static final class Model {
        public final Map<String, Double> ability = new HashMap<>();
        public final Map<String, Double> difficulty = new HashMap<>();
        public final Map<String, Integer> studentAnswers = new HashMap<>();
        public final Map<String, Integer> questionAnswers = new HashMap<>();

        public double ability(String studentId) {
            Double v = ability.get(studentId);
            return v == null ? 0 : v;
        }
    }

    public static final class Hint {
        /** Predicted chance (0..1, rounded to 3 places) of a correct answer. */
        public double expected;
        /** "easy", "right" or "hard". */
        public String fit;
        public boolean mastered;
        public boolean recommended;
    }

    public static final class Ranking {
        public final List<String> order = new ArrayList<>();
        public final Map<String, Hint> hints = new HashMap<>();
    }

    public static double initialDifficulty(String label) {
        return "easy".equals(label) ? -1 : "hard".equals(label) ? 1 : 0;
    }

    public static double predict(double ability, double difficulty) {
        return 1 / (1 + Math.exp(-(ability - difficulty)));
    }

    private static double uncertainty(int n) {
        return ALPHA / (1 + BETA * n);
    }

    public static String fitOf(double expected) {
        return expected >= 0.9 ? "easy" : expected < 0.5 ? "hard" : "right";
    }

    /** Builds the model; only a student's first answer to a question counts (by time, then student, then question). */
    public static Model build(List<Answer> answers, Map<String, String> labels) {
        List<Answer> sorted = new ArrayList<>();
        for (Answer a : answers) if (a != null && !Double.isNaN(a.fraction) && !Double.isInfinite(a.fraction)) sorted.add(a);
        Collections.sort(sorted, (a, b) -> {
            int c = a.at.compareTo(b.at);
            if (c != 0) return c;
            c = a.studentId.compareTo(b.studentId);
            return c != 0 ? c : a.questionId.compareTo(b.questionId);
        });
        Model m = new Model();
        Set<String> seen = new HashSet<>();
        for (Answer a : sorted) {
            if (!seen.add(a.studentId + '\u0000' + a.questionId)) continue;
            double th = m.ability(a.studentId);
            Double known = m.difficulty.get(a.questionId);
            double d = known != null ? known : initialDifficulty(labels == null ? null : labels.get(a.questionId));
            Integer ns = m.studentAnswers.get(a.studentId);
            Integer nq = m.questionAnswers.get(a.questionId);
            int n1 = ns == null ? 0 : ns;
            int n2 = nq == null ? 0 : nq;
            double r = Math.max(0, Math.min(1, a.fraction));
            double err = r - predict(th, d);
            m.ability.put(a.studentId, th + uncertainty(n1) * err);
            m.difficulty.put(a.questionId, d - uncertainty(n2) * err);
            m.studentAnswers.put(a.studentId, n1 + 1);
            m.questionAnswers.put(a.questionId, n2 + 1);
        }
        return m;
    }

    /**
     * Order and hints for questions (ids with their difficulty labels): not yet
     * mastered first, closest to the target success rate first; mastered last.
     * The first question that is not mastered is recommended.
     */
    public static Ranking rank(Model model, String studentId, List<String> questionIds, Map<String, String> labels, Map<String, Double> bestFraction) {
        final double ability = model.ability(studentId);
        final Ranking out = new Ranking();
        final List<Object[]> scored = new ArrayList<>();
        for (int i = 0; i < questionIds.size(); i++) {
            String id = questionIds.get(i);
            Double known = model.difficulty.get(id);
            double d = known != null ? known : initialDifficulty(labels == null ? null : labels.get(id));
            double expected = predict(ability, d);
            Double best = bestFraction == null ? null : bestFraction.get(id);
            boolean mastered = best != null && best >= 1 - 1e-9;
            Hint h = new Hint();
            h.expected = Math.round(expected * 1000) / 1000.0;
            h.fit = fitOf(expected);
            h.mastered = mastered;
            out.hints.put(id, h);
            scored.add(new Object[] {id, i, mastered, Math.abs(expected - TARGET)});
        }
        Collections.sort(scored, (a, b) -> {
            boolean ma = (Boolean) a[2];
            boolean mb = (Boolean) b[2];
            if (ma != mb) return ma ? 1 : -1;
            int c = Double.compare((Double) a[3], (Double) b[3]);
            return c != 0 ? c : Integer.compare((Integer) a[1], (Integer) b[1]);
        });
        boolean recommended = false;
        for (Object[] s : scored) {
            out.order.add((String) s[0]);
            if (!recommended && !(Boolean) s[2]) {
                out.hints.get((String) s[0]).recommended = true;
                recommended = true;
            }
        }
        return out;
    }
}
