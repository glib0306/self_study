package com.selfstudy.learningexplorer.core;

import org.json.JSONArray;

/**
 * Face template handling (SRS 6.2) for the 128-number descriptors produced by
 * face-api's recognition network: the same enrollment and matching rules as
 * the Windows Learning Browser so a template means the same on both.
 */
public final class FaceMatch {
    public static final int LENGTH = 128;
    public static final int ENROLL_SAMPLES = 3;
    public static final double SAMPLE_SPREAD = 0.4;
    public static final double DEFAULT_THRESHOLD = 0.5;
    /** Identification without a username needs this margin between the best and second-best account. */
    public static final double MARGIN = 0.05;

    private FaceMatch() {}

    public static double[] parse(JSONArray a) throws UserException {
        if (a == null || a.length() != LENGTH) throw new UserException("Invalid face data.");
        double[] d = new double[LENGTH];
        for (int i = 0; i < LENGTH; i++) {
            double v = a.optDouble(i, Double.NaN);
            if (Double.isNaN(v) || Double.isInfinite(v) || Math.abs(v) > 10) throw new UserException("Invalid face data.");
            d[i] = v;
        }
        return d;
    }

    public static double distance(double[] a, double[] b) {
        double s = 0;
        for (int i = 0; i < LENGTH; i++) {
            double d = a[i] - b[i];
            s += d * d;
        }
        return Math.sqrt(s);
    }

    /** Averages enrollment samples; fails when they differ too much (not the same face). */
    public static double[] enroll(double[][] samples) throws UserException {
        if (samples.length < 1 || samples.length > 10) throw new UserException("Invalid face samples.");
        double[] mean = new double[LENGTH];
        for (double[] s : samples) for (int i = 0; i < LENGTH; i++) mean[i] += s[i] / samples.length;
        for (double[] s : samples)
            if (distance(s, mean) > SAMPLE_SPREAD) throw new UserException("The face samples differ too much. Look straight at the camera in good light and try again.");
        for (int i = 0; i < LENGTH; i++) mean[i] = Math.round(mean[i] * 1e6) / 1e6;
        return mean;
    }

    public static JSONArray toJson(double[] d) {
        JSONArray a = new JSONArray();
        for (double v : d) {
            try {
                a.put(v);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }
        return a;
    }
}
