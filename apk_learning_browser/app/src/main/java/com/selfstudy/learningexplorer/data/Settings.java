package com.selfstudy.learningexplorer.data;

import com.selfstudy.learningexplorer.core.FaceMatch;
import com.selfstudy.learningexplorer.core.ScoreRules;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONObject;

/** Preferences of Learning Explorer on this device (stored as JSON in the settings table). */
public final class Settings {
    /** "system", "en" or "zh-CN". */
    public String language = "system";
    /** "system", "light" or "dark". */
    public String theme = "light";
    public boolean faceLoginEnabled = true;
    public double faceThreshold = FaceMatch.DEFAULT_THRESHOLD;
    public boolean revealAnswers = true;
    public boolean notesEnabled = true;
    public boolean rememberLastCourse = true;
    public int readerFontPercent = 100;
    public ScoreRules scoreRules = ScoreRules.defaults();
    /** Name shown to the administrator in .slspsync files; empty = the device model. */
    public String deviceName = "";

    static Settings fromJson(String json) {
        Settings s = new Settings();
        if (json == null) return s;
        try {
            JSONObject o = new JSONObject(json);
            s.language = pick(o.optString("language", s.language), "system", "en", "zh-CN");
            s.theme = pick(o.optString("theme", s.theme), "light", "dark", "system");
            s.faceLoginEnabled = o.optBoolean("faceLoginEnabled", s.faceLoginEnabled);
            s.faceThreshold = Math.max(0.3, Math.min(0.6, o.optDouble("faceThreshold", s.faceThreshold)));
            s.revealAnswers = o.optBoolean("revealAnswers", s.revealAnswers);
            s.notesEnabled = o.optBoolean("notesEnabled", s.notesEnabled);
            s.rememberLastCourse = o.optBoolean("rememberLastCourse", s.rememberLastCourse);
            s.readerFontPercent = Math.max(80, Math.min(160, o.optInt("readerFontPercent", s.readerFontPercent)));
            JSONObject r = o.optJSONObject("scoreRules");
            if (r != null) s.scoreRules = ScoreRules.validate(r, ScoreRules.defaults());
            s.deviceName = deviceName(o.optString("deviceName", ""));
        } catch (Exception e) {
            return new Settings();
        }
        return s;
    }

    private static String pick(String v, String... allowed) {
        for (String a : allowed) if (a.equals(v)) return v;
        return allowed[0];
    }

    JSONObject toJson() {
        try {
            return new JSONObject().put("language", language).put("theme", theme).put("faceLoginEnabled", faceLoginEnabled).put("faceThreshold", faceThreshold)
                .put("revealAnswers", revealAnswers).put("notesEnabled", notesEnabled).put("rememberLastCourse", rememberLastCourse)
                .put("readerFontPercent", readerFontPercent).put("scoreRules", scoreRules.toJson()).put("deviceName", deviceName);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    Settings copy() {
        return fromJson(toJson().toString());
    }

    /** Trimmed, single line, at most 60 characters. */
    public static String deviceName(String v) {
        String n = v == null ? "" : v.replaceAll("[\r\n\t]+", " ").trim();
        return n.length() > 60 ? n.substring(0, 60) : n;
    }

    /** Validates a new face threshold (0.30 strict .. 0.60 tolerant). */
    static double threshold(double v) throws UserException {
        if (Double.isNaN(v) || v < 0.3 || v > 0.6) throw new UserException("The match strictness must be between 0.30 and 0.60.");
        return Math.round(v * 100) / 100.0;
    }
}
