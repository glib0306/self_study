package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.ScoreRules;
import com.selfstudy.learningexplorer.core.Scoring;
import com.selfstudy.learningexplorer.core.Shuffle;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;

/**
 * Examinations (SRS 6.4, 7.2): timed attempts that survive app restarts,
 * autosave, automatic submission when the time is up, scoring with the shared
 * rules, learning-score changes and stored results for review and export.
 * Responses are stored in the scorer form (see {@link Scoring}).
 */
public final class Exams {
    /** Grace after the deadline for answers already being saved. */
    private static final long GRACE_MS = 5000;
    private static final String SELECT = "SELECT id, student_id, course_id, package_id, assessment_id, status, question_order, responses, flagged, current_index, started_at, deadline_at,"
        + " submitted_at, auto_submitted, score, total_score, percent, passed, result_json, score_delta FROM exam_attempts";

    private final Store store;

    Exams(Store store) {
        this.store = store;
    }

    public static final class Summary {
        public String courseId;
        public String courseTitle;
        public JSONObject assessment;
        public int questionCount;
        public int attempts;
        public Double bestPercent;
        public String inProgressAttemptId;
    }

    public static final class Attempt {
        public String id;
        public String courseId;
        public String courseTitle;
        public JSONObject assessment;
        public List<JSONObject> questions = new ArrayList<>();
        public JSONObject responses;
        public JSONArray flagged;
        public int currentIndex;
        public String startedAt;
        public String deadlineAt;
        public String status;
        public JSONArray categories;
    }

    public static final class Result {
        public String attemptId;
        public String courseId;
        public String courseTitle;
        public String assessmentId;
        public String assessmentTitle;
        public double score;
        public double totalScore;
        public double percent;
        public boolean passed;
        public double passingScore;
        public String startedAt;
        public String submittedAt;
        public long durationSeconds;
        public int correctCount;
        public int questionCount;
        public JSONArray byCategory;
        public JSONArray strongAreas;
        public JSONArray weakAreas;
        public JSONArray sectionsToReview;
        public JSONObject questionFractions;
        public JSONArray categoryScores;
        public int scoreDelta;
        public boolean autoSubmitted;
    }

    private static JSONObject assessment(JSONObject doc, String id) throws UserException {
        JSONArray a = doc.optJSONArray("assessments");
        for (int i = 0; a != null && i < a.length(); i++) if (id.equals(a.optJSONObject(i).optString("id"))) return a.optJSONObject(i);
        throw new UserException("Assessment not found.");
    }

    /** Assessments of the authorised courses (courses that cannot be opened are skipped). */
    public List<Summary> list(String courseIdFilter) throws UserException {
        Student me = store.requireStudent();
        List<Summary> out = new ArrayList<>();
        for (Library.Pkg p : store.library.packages()) {
            if (courseIdFilter != null && !courseIdFilter.equals(p.courseId)) continue;
            JSONObject doc;
            try {
                doc = store.library.load(p.courseId);
            } catch (UserException e) {
                continue;
            }
            JSONArray as = doc.optJSONArray("assessments");
            for (int i = 0; as != null && i < as.length(); i++) {
                JSONObject a = as.optJSONObject(i);
                Summary s = new Summary();
                s.courseId = p.courseId;
                s.courseTitle = doc.optJSONObject("course").optString("title");
                s.assessment = a;
                JSONArray ids = a.optJSONArray("questionIds");
                for (int k = 0; ids != null && k < ids.length(); k++) if (Learning.findQuestion(doc, ids.optString(k)) != null) s.questionCount++;
                for (ContentValues r : store.db.rows("SELECT id, status, percent FROM exam_attempts WHERE student_id = ? AND assessment_id = ? ORDER BY started_at", me.id, a.optString("id"))) {
                    if ("submitted".equals(r.getAsString("status"))) {
                        s.attempts++;
                        double pct = r.getAsDouble("percent") == null ? 0 : r.getAsDouble("percent");
                        s.bestPercent = s.bestPercent == null ? pct : Math.max(s.bestPercent, pct);
                    } else s.inProgressAttemptId = r.getAsString("id");
                }
                if (s.questionCount > 0) out.add(s);
            }
        }
        return out;
    }

    /** Starts an attempt, or resumes the one in progress (synchronized: a double tap must not create two attempts). */
    public synchronized Attempt start(String courseId, String assessmentId) throws Exception {
        Student me = store.requireStudent();
        JSONObject doc = store.library.load(courseId);
        JSONObject a = assessment(doc, assessmentId);
        String open = store.db.scalar("SELECT id FROM exam_attempts WHERE student_id = ? AND assessment_id = ? AND status = 'in_progress'", me.id, assessmentId);
        if (open != null) return view(open);
        store.score.requireCanStudy(me.id);
        List<String> ids = new ArrayList<>();
        JSONArray qids = a.optJSONArray("questionIds");
        for (int i = 0; qids != null && i < qids.length(); i++) if (Learning.findQuestion(doc, qids.optString(i)) != null) ids.add(qids.optString(i));
        if (ids.isEmpty()) throw new UserException("This assessment has no questions.");
        List<String> order = a.optBoolean("shuffleQuestions") ? Shuffle.seeded(ids, Bytes.hex(Bytes.random(8))) : ids;
        String id = Db.newId();
        long now = System.currentTimeMillis();
        int minutes = a.optInt("durationMinutes", 0);
        store.score.ensureStarted(me.id);
        store.db.exec("INSERT INTO exam_attempts (id, student_id, course_id, package_id, assessment_id, status, question_order, started_at, deadline_at) VALUES (?, ?, ?, ?, ?, 'in_progress', ?, ?, ?)",
            id, me.id, courseId, store.library.packageFor(courseId).id, assessmentId, new JSONArray(order).toString(), LicenseToken.iso(now), minutes > 0 ? LicenseToken.iso(now + minutes * 60000L) : null);
        store.audit("exam_start", "assessment", assessmentId, a.optString("title"));
        return view(id);
    }

    private ContentValues row(String attemptId) throws UserException {
        Student me = store.requireStudent();
        ContentValues r = store.db.row(SELECT + " WHERE id = ? AND student_id = ?", attemptId, me.id);
        if (r == null) throw new UserException("Assessment attempt not found.");
        return r;
    }

    private static boolean expired(ContentValues r) {
        Date d = LicenseToken.parseIso(r.getAsString("deadline_at"));
        return d != null && System.currentTimeMillis() > d.getTime() + GRACE_MS;
    }

    /** The attempt; an expired attempt in progress is submitted first. */
    public Attempt view(String attemptId) throws Exception {
        ContentValues r = row(attemptId);
        if ("in_progress".equals(r.getAsString("status")) && expired(r)) {
            submit(attemptId, null, true);
            r = row(attemptId);
        }
        JSONObject doc = store.library.load(r.getAsString("course_id"));
        Attempt at = new Attempt();
        at.id = r.getAsString("id");
        at.courseId = r.getAsString("course_id");
        at.courseTitle = doc.optJSONObject("course").optString("title");
        at.assessment = assessment(doc, r.getAsString("assessment_id"));
        JSONArray order = new JSONArray(r.getAsString("question_order"));
        for (int i = 0; i < order.length(); i++) {
            JSONObject q = Learning.findQuestion(doc, order.optString(i));
            if (q != null) at.questions.add(q);
        }
        at.responses = new JSONObject(r.getAsString("responses"));
        at.flagged = new JSONArray(r.getAsString("flagged"));
        at.currentIndex = r.getAsInteger("current_index");
        at.startedAt = r.getAsString("started_at");
        at.deadlineAt = r.getAsString("deadline_at");
        at.status = r.getAsString("status");
        at.categories = doc.optJSONArray("categories");
        return at;
    }

    private static JSONObject clean(JSONObject raw, JSONArray order) {
        JSONObject out = new JSONObject();
        if (raw == null) return out;
        for (int i = 0; i < order.length(); i++) {
            JSONObject v = raw.optJSONObject(order.optString(i));
            try {
                if (v != null && v.toString().length() < 20000) out.put(order.optString(i), v);
            } catch (Exception ignored) {
                // skip
            }
        }
        return out;
    }

    /** Autosave. Returns false when the time is over (the attempt was submitted). */
    public boolean save(String attemptId, JSONObject responses, JSONArray flagged, int currentIndex) throws Exception {
        ContentValues r = row(attemptId);
        if (!"in_progress".equals(r.getAsString("status"))) return false;
        if (expired(r)) {
            submit(attemptId, null, true);
            return false;
        }
        JSONArray order = new JSONArray(r.getAsString("question_order"));
        int idx = currentIndex >= 0 && currentIndex < order.length() ? currentIndex : r.getAsInteger("current_index");
        // Only while still in progress: an autosave racing with the submission must not replace the scored answers.
        store.db.exec("UPDATE exam_attempts SET responses = ?, flagged = ?, current_index = ? WHERE id = ? AND status = 'in_progress'", clean(responses, order).toString(), flagged == null ? "[]" : flagged.toString(), idx, attemptId);
        return true;
    }

    /**
     * Submits and scores an attempt. Answers sent after the deadline (plus a
     * short grace period) are ignored; the last autosaved answers count.
     * Submitting twice returns the first result.
     */
    public synchronized Result submit(String attemptId, JSONObject responses, boolean auto) throws Exception {
        final Student me = store.requireStudent();
        final ContentValues r = row(attemptId);
        if ("submitted".equals(r.getAsString("status"))) return result(attemptId);
        JSONArray order = new JSONArray(r.getAsString("question_order"));
        final boolean late = expired(r);
        final JSONObject raw = responses != null && !late ? clean(responses, order) : new JSONObject(r.getAsString("responses"));
        JSONObject doc = store.library.load(r.getAsString("course_id"));
        final JSONObject a = assessment(doc, r.getAsString("assessment_id"));
        List<JSONObject> questions = new ArrayList<>();
        for (int i = 0; i < order.length(); i++) {
            JSONObject q = Learning.findQuestion(doc, order.optString(i));
            if (q != null) questions.add(q);
        }
        JSONObject scoredAssessment = new JSONObject(a.toString()).put("questionIds", order);
        final Scoring.Result res = Scoring.scoreAssessment(scoredAssessment, questions, raw, doc.optJSONArray("categories"), Learning.sectionTitles(doc));
        final JSONObject stored = new JSONObject();
        JSONObject fractions = new JSONObject();
        int correct = 0;
        for (Scoring.QuestionResult q : res.questionResults) {
            fractions.put(q.questionId, q.fraction);
            if (q.correct) correct++;
        }
        JSONArray byCat = new JSONArray();
        JSONArray catScores = new JSONArray();
        for (Scoring.Area c : res.byCategory) {
            byCat.put(new JSONObject().put("name", c.name).put("percent", c.percent).put("earned", c.earned).put("max", c.max));
            catScores.put(new JSONObject().put("categoryName", c.name).put("percent", c.percent));
        }
        stored.put("courseTitle", doc.optJSONObject("course").optString("title")).put("assessmentTitle", a.optString("title")).put("passingScore", a.optDouble("passingScore", 0))
            .put("byCategory", byCat).put("strongAreas", new JSONArray(res.strongAreas)).put("weakAreas", new JSONArray(res.weakAreas))
            .put("sectionsToReview", new JSONArray(res.sectionsToReview)).put("correctCount", correct).put("questionCount", res.questionResults.size())
            .put("questionFractions", fractions).put("categoryScores", catScores);
        final long previous = store.db.count("SELECT COUNT(*) FROM exam_attempts WHERE student_id = ? AND assessment_id = ? AND status = 'submitted'", me.id, a.optString("id"));
        final ScoreRules rules = store.score.rules();
        double total = a.optDouble("totalScore", 100);
        final double passingPercent = total > 0 ? 100 * a.optDouble("passingScore", 60) / total : 60;
        final int[] delta = {0};
        final String submittedAt = late && r.getAsString("deadline_at") != null ? r.getAsString("deadline_at") : LicenseToken.isoNow();
        final Result[] out = new Result[1];
        store.db.tx(() -> {
            if (!rules.firstAttemptOnly || previous == 0)
                delta[0] = store.score.apply(me.id, "exam", rules.examPoints(res.methodPercent, res.passed, passingPercent), r.getAsString("course_id"), a.optString("id"),
                    (res.passed ? "Passed: " : "Not passed: ") + a.optString("title") + " (" + Math.round(res.methodPercent) + "%)");
            store.db.exec("UPDATE exam_attempts SET status = 'submitted', responses = ?, submitted_at = ?, auto_submitted = ?, score = ?, total_score = ?, percent = ?, passed = ?, result_json = ?, score_delta = ? WHERE id = ?",
                raw.toString(), submittedAt, auto || late ? 1 : 0, res.scaledScore, a.optDouble("totalScore", 100), res.methodPercent, res.passed ? 1 : 0, stored.toString(), delta[0], attemptId);
            // The result goes to the sync outbox in the same transaction (SyncOutbox: nothing is lost by a crash in between).
            out[0] = result(attemptId);
            store.outbox.record(SyncOutbox.RESULT, attemptId, "create", record(me, out[0]), me.id);
        });
        store.audit("exam_submit", "assessment", a.optString("id"), res.scaledScore + "/" + a.optDouble("totalScore", 100) + (auto || late ? " (time up)" : ""));
        store.activity("exam", (res.passed ? "Passed: " : "Completed: ") + a.optString("title"), fmt(res.scaledScore) + " / " + fmt(a.optDouble("totalScore", 100)));
        return out[0];
    }

    static String fmt(double v) {
        return v == Math.floor(v) ? String.valueOf((long) v) : String.valueOf(Math.round(v * 10) / 10.0);
    }

    private Result toResult(ContentValues r) {
        Result o = new Result();
        JSONObject s;
        try {
            s = r.getAsString("result_json") == null ? new JSONObject() : new JSONObject(r.getAsString("result_json"));
        } catch (Exception e) {
            s = new JSONObject();
        }
        o.attemptId = r.getAsString("id");
        o.courseId = r.getAsString("course_id");
        o.courseTitle = s.optString("courseTitle");
        o.assessmentId = r.getAsString("assessment_id");
        o.assessmentTitle = s.optString("assessmentTitle");
        o.score = r.getAsDouble("score") == null ? 0 : r.getAsDouble("score");
        o.totalScore = r.getAsDouble("total_score") == null ? 0 : r.getAsDouble("total_score");
        o.percent = r.getAsDouble("percent") == null ? 0 : r.getAsDouble("percent");
        o.passed = r.getAsInteger("passed") != null && r.getAsInteger("passed") != 0;
        o.passingScore = s.optDouble("passingScore", 0);
        o.startedAt = r.getAsString("started_at");
        o.submittedAt = r.getAsString("submitted_at") == null ? o.startedAt : r.getAsString("submitted_at");
        Date a = LicenseToken.parseIso(o.startedAt);
        Date b = LicenseToken.parseIso(o.submittedAt);
        o.durationSeconds = a == null || b == null ? 0 : Math.max(0, (b.getTime() - a.getTime()) / 1000);
        o.correctCount = s.optInt("correctCount");
        o.questionCount = s.optInt("questionCount");
        o.byCategory = s.optJSONArray("byCategory") == null ? new JSONArray() : s.optJSONArray("byCategory");
        o.strongAreas = s.optJSONArray("strongAreas") == null ? new JSONArray() : s.optJSONArray("strongAreas");
        o.weakAreas = s.optJSONArray("weakAreas") == null ? new JSONArray() : s.optJSONArray("weakAreas");
        o.sectionsToReview = s.optJSONArray("sectionsToReview") == null ? new JSONArray() : s.optJSONArray("sectionsToReview");
        o.questionFractions = s.optJSONObject("questionFractions") == null ? new JSONObject() : s.optJSONObject("questionFractions");
        o.categoryScores = s.optJSONArray("categoryScores") == null ? new JSONArray() : s.optJSONArray("categoryScores");
        o.scoreDelta = r.getAsInteger("score_delta") == null ? 0 : r.getAsInteger("score_delta");
        o.autoSubmitted = r.getAsInteger("auto_submitted") != null && r.getAsInteger("auto_submitted") != 0;
        return o;
    }

    public Result result(String attemptId) throws UserException {
        ContentValues r = row(attemptId);
        if (!"submitted".equals(r.getAsString("status"))) throw new UserException("This attempt has not been submitted yet.");
        return toResult(r);
    }

    public List<Result> history() throws UserException {
        Student me = store.requireStudent();
        List<Result> out = new ArrayList<>();
        for (ContentValues r : store.db.rows(SELECT + " WHERE student_id = ? AND status = 'submitted' ORDER BY submitted_at DESC", me.id)) out.add(toResult(r));
        return out;
    }

    /** A result record in the slsp-results format the Teacher app imports. */
    JSONObject record(Student me, Result r) {
        try {
            return new JSONObject().put("studentId", store.deviceId + ":" + me.username).put("studentName", me.displayName).put("courseId", r.courseId)
                .put("courseTitle", r.courseTitle).put("assessmentId", r.assessmentId).put("assessmentTitle", r.assessmentTitle).put("score", r.score)
                .put("totalScore", r.totalScore).put("percent", r.percent).put("passed", r.passed).put("categoryScores", r.categoryScores)
                .put("questionFractions", r.questionFractions).put("takenAt", r.submittedAt);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** Adds question titles and correct answers so the Teacher app can name each question. */
    static void addQuestionInfo(JSONObject rec, JSONObject doc, JSONObject fractions) {
        if (doc == null || fractions == null) return;
        try {
            JSONObject titles = new JSONObject();
            JSONObject answers = new JSONObject();
            java.util.Iterator<String> it = fractions.keys();
            while (it.hasNext()) {
                String id = it.next();
                JSONObject q = Learning.findQuestion(doc, id);
                if (q == null) continue;
                titles.put(id, questionLabel(q));
                String a = correctAnswerText(q);
                if (a.length() > 0) answers.put(id, a);
            }
            rec.put("questionTitles", titles).put("questionAnswers", answers);
        } catch (Exception ignored) {
            // the record stays valid without the names
        }
    }

    private static String clip(String s, int n) {
        String t = (s == null ? "" : s).replaceAll("<[^>]*>", " ").replaceAll("\\s+", " ").trim();
        return t.length() > n ? t.substring(0, n - 1) + "…" : t;
    }

    static String questionLabel(JSONObject q) {
        String t = clip(q.optString("title"), 160);
        if (t.length() == 0) t = clip(q.optString("description"), 160);
        return t.length() > 0 ? t : q.optString("type").replace('_', ' ');
    }

    private static String options(JSONArray opts, List<String> ids) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; opts != null && i < opts.length(); i++) {
            JSONObject o = opts.optJSONObject(i);
            if (o == null || !ids.contains(o.optString("id"))) continue;
            if (sb.length() > 0) sb.append("; ");
            sb.append((char) ('A' + i)).append(". ").append(clip(o.optString("text"), 80));
        }
        return sb.toString();
    }

    private static List<String> strings(JSONArray a) {
        List<String> out = new ArrayList<>();
        for (int i = 0; a != null && i < a.length(); i++) out.add(a.optString(i));
        return out;
    }

    private static String join(List<String> parts, String sep) {
        StringBuilder sb = new StringBuilder();
        for (String p : parts) { if (sb.length() > 0) sb.append(sep); sb.append(p); }
        return sb.toString();
    }

    /** The correct answer as plain text (same wording as the Windows Learning Explorer). */
    static String correctAnswerText(JSONObject q) {
        JSONObject s = q.optJSONObject("spec");
        if (s == null) return "";
        String type = s.optString("type");
        List<String> parts = new ArrayList<>();
        String out = "";
        if ("single_choice".equals(type)) {
            List<String> ids = new ArrayList<>();
            if (!s.isNull("correctOptionId")) ids.add(s.optString("correctOptionId"));
            out = options(s.optJSONArray("options"), ids);
        } else if ("multiple_choice".equals(type)) {
            out = options(s.optJSONArray("options"), strings(s.optJSONArray("correctOptionIds")));
        } else if ("fill_blank".equals(type)) {
            JSONArray b = s.optJSONArray("blanks");
            for (int i = 0; b != null && i < b.length(); i++) {
                JSONObject bl = b.optJSONObject(i);
                if (bl == null) continue;
                parts.add((b.length() > 1 ? "(" + (i + 1) + ") " : "") + join(strings(bl.optJSONArray("acceptedAnswers")), " / "));
            }
            out = join(parts, "; ");
        } else if ("matching".equals(type)) {
            JSONArray p = s.optJSONArray("pairs");
            for (int i = 0; p != null && i < p.length(); i++) {
                JSONObject pr = p.optJSONObject(i);
                if (pr != null) parts.add(clip(pr.optString("left"), 40) + " → " + clip(pr.optString("right"), 40));
            }
            out = join(parts, "; ");
        } else if ("figure_selection".equals(type)) {
            JSONArray r = s.optJSONArray("regions");
            for (int i = 0; r != null && i < r.length(); i++) {
                JSONObject rg = r.optJSONObject(i);
                if (rg != null && rg.optBoolean("correct")) parts.add(rg.optString("label"));
            }
            out = join(parts, "; ");
        } else if ("audio_listening".equals(type)) {
            out = "text".equals(s.optString("answerMode"))
                ? join(strings(s.optJSONArray("acceptedAnswers")), " / ")
                : options(s.optJSONArray("options"), strings(s.optJSONArray("correctOptionIds")));
        } else if ("jigsaw".equals(type)) {
            out = "Complete the " + s.optInt("rows") + "×" + s.optInt("cols") + " picture";
        }
        return clip(out, 300);
    }

    /** Result file for the teacher (oldest first). */
    public JSONObject exportResults() throws Exception {
        Student me = store.requireStudent();
        // The teacher learns about a modified Learning Explorer from this file (data.Integrity).
        Integrity.State device = store.integrity.check();
        List<Result> h = history();
        if (h.isEmpty() && !device.cracked) throw new UserException("There are no examination results to export yet.");
        JSONArray results = new JSONArray();
        java.util.Map<String, JSONObject> docs = new java.util.HashMap<>();
        for (int i = h.size() - 1; i >= 0; i--) {
            Result r = h.get(i);
            JSONObject rec = record(me, r);
            if (!docs.containsKey(r.courseId)) {
                JSONObject doc = null;
                try { doc = store.library.load(r.courseId); } catch (Exception e) { /* removed or locked: the teacher sees the question ID */ }
                docs.put(r.courseId, doc);
            }
            addQuestionInfo(rec, docs.get(r.courseId), r.questionFractions);
            results.put(rec);
        }
        store.audit("export", "results", null, h.size() + " results");
        return new JSONObject().put("format", "slsp-results").put("formatVersion", 1).put("exportedAt", LicenseToken.isoNow())
            .put("device", store.integrity.deviceReport(device)).put("results", results);
    }
}
