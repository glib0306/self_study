package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.Adaptive;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.ScoreRules;
import com.selfstudy.learningexplorer.core.Scoring;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Chapter and section navigation, learning progress, notes, bookmarks and
 * practice questions (SRS 6.4, 7.2). Section completion and practice answers
 * change the learning score through the configured rules.
 */
public final class Learning {
    public static final String NOT_STARTED = "not_started";
    public static final String IN_PROGRESS = "in_progress";
    public static final String COMPLETED = "completed";

    private final Store store;

    Learning(Store store) {
        this.store = store;
    }

    /* ---------------- course document helpers ---------------- */

    public static final class SectionRef {
        public JSONObject chapter;
        public JSONObject section;
        public int chapterIndex;
        public int index;
    }

    public static List<SectionRef> flatSections(JSONObject doc) {
        List<SectionRef> out = new ArrayList<>();
        JSONArray chapters = sorted(doc.optJSONArray("chapters"));
        for (int c = 0; c < chapters.length(); c++) {
            JSONObject ch = chapters.optJSONObject(c);
            JSONArray sections = sorted(ch.optJSONArray("sections"));
            for (int s = 0; s < sections.length(); s++) {
                SectionRef r = new SectionRef();
                r.chapter = ch;
                r.section = sections.optJSONObject(s);
                r.chapterIndex = c;
                r.index = out.size();
                out.add(r);
            }
        }
        return out;
    }

    /** Items ordered by their "position" field. */
    public static JSONArray sorted(JSONArray a) {
        List<JSONObject> list = new ArrayList<>();
        for (int i = 0; a != null && i < a.length(); i++) if (a.optJSONObject(i) != null) list.add(a.optJSONObject(i));
        java.util.Collections.sort(list, (x, y) -> Double.compare(x.optDouble("position", 0), y.optDouble("position", 0)));
        JSONArray out = new JSONArray();
        for (JSONObject o : list) out.put(o);
        return out;
    }

    public static SectionRef findSection(JSONObject doc, String sectionId) throws UserException {
        for (SectionRef r : flatSections(doc)) if (sectionId.equals(r.section.optString("id"))) return r;
        throw new UserException("Section not found.");
    }

    public static JSONObject findQuestion(JSONObject doc, String questionId) {
        for (SectionRef r : flatSections(doc)) {
            JSONArray qs = r.section.optJSONArray("questions");
            for (int i = 0; qs != null && i < qs.length(); i++) if (questionId.equals(qs.optJSONObject(i).optString("id"))) return qs.optJSONObject(i);
        }
        return null;
    }

    public static List<JSONObject> allQuestions(JSONObject doc) {
        List<JSONObject> out = new ArrayList<>();
        for (SectionRef r : flatSections(doc)) {
            JSONArray qs = sorted(r.section.optJSONArray("questions"));
            for (int i = 0; i < qs.length(); i++) out.add(qs.optJSONObject(i));
        }
        return out;
    }

    public static Map<String, String> sectionTitles(JSONObject doc) {
        Map<String, String> m = new HashMap<>();
        for (SectionRef r : flatSections(doc)) m.put(r.section.optString("id"), r.section.optString("title"));
        return m;
    }

    /* ---------------- progress ---------------- */

    public Map<String, String> statuses(String courseId) throws UserException {
        Student me = store.requireStudent();
        Map<String, String> m = new HashMap<>();
        for (ContentValues r : store.db.rows("SELECT section_id, status FROM section_progress WHERE student_id = ? AND course_id = ?", me.id, courseId))
            m.put(r.getAsString("section_id"), r.getAsString("status"));
        return m;
    }

    public String lastSectionId(String courseId) throws UserException {
        Student me = store.requireStudent();
        return store.db.scalar("SELECT last_section_id FROM course_state WHERE student_id = ? AND course_id = ?", me.id, courseId);
    }

    /** Opens a section: records it as the place to continue and marks it in progress. */
    public SectionRef open(String courseId, String sectionId) throws UserException {
        Student me = store.requireStudent();
        store.score.requireCanStudy(me.id);
        JSONObject doc = store.library.load(courseId);
        SectionRef ref = findSection(doc, sectionId);
        String now = LicenseToken.isoNow();
        store.db.exec("INSERT OR REPLACE INTO course_state (student_id, course_id, last_section_id, last_section_title, last_chapter_title, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            me.id, courseId, sectionId, ref.section.optString("title"), ref.chapter.optString("title"), now);
        if (store.db.count("SELECT COUNT(*) FROM section_progress WHERE student_id = ? AND section_id = ?", me.id, sectionId) == 0) {
            store.db.exec("INSERT INTO section_progress (student_id, course_id, section_id, status, updated_at) VALUES (?, ?, ?, ?, ?)", me.id, courseId, sectionId, IN_PROGRESS, now);
            recordProgress(me, courseId, sectionId, IN_PROGRESS, null);
        }
        return ref;
    }

    private void recordProgress(Student me, String courseId, String sectionId, String status, String completedAt) {
        try {
            store.outbox.record(SyncOutbox.PROGRESS, me.id + ":" + sectionId, "upsert", new JSONObject().put("courseId", courseId).put("sectionId", sectionId)
                .put("status", status).put("completedAt", completedAt == null ? JSONObject.NULL : completedAt), me.id);
        } catch (Exception ignored) {
            // plain values
        }
    }

    /** Marks a section completed; the first completion earns learning-score points. Returns the score change. */
    public int complete(final String courseId, final String sectionId) throws UserException {
        final Student me = store.requireStudent();
        store.score.requireCanStudy(me.id);
        final JSONObject doc = store.library.load(courseId);
        final SectionRef ref = findSection(doc, sectionId);
        final int[] delta = {0};
        final boolean[] changed = {false};
        try {
            // One transaction: two quick taps cannot both see "not completed" and earn the points twice.
            store.db.tx(() -> {
                String status = store.db.scalar("SELECT status FROM section_progress WHERE student_id = ? AND section_id = ?", me.id, sectionId);
                if (COMPLETED.equals(status)) return;
                String now = LicenseToken.isoNow();
                if (status != null) store.db.exec("UPDATE section_progress SET status = ?, completed_at = ?, updated_at = ? WHERE student_id = ? AND section_id = ?", COMPLETED, now, now, me.id, sectionId);
                else store.db.exec("INSERT INTO section_progress (student_id, course_id, section_id, status, completed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", me.id, courseId, sectionId, COMPLETED, now, now);
                recordProgress(me, courseId, sectionId, COMPLETED, now);
                delta[0] = store.score.apply(me.id, "section", store.score.rules().sectionCompleted, courseId, sectionId, "Completed section: " + ref.section.optString("title"));
                changed[0] = true;
            });
        } catch (UserException e) {
            throw e;
        } catch (Exception e) {
            throw new UserException("The progress could not be saved.");
        }
        if (changed[0]) store.activity("section", "Completed: " + ref.section.optString("title"), doc.optJSONObject("course").optString("title"));
        return delta[0];
    }

    public void saveScroll(String sectionId, float value) {
        Student me = store.student();
        if (me == null || Float.isNaN(value)) return;
        store.db.exec("UPDATE section_progress SET scroll = ? WHERE student_id = ? AND section_id = ?", Math.max(0, Math.min(1, value)), me.id, sectionId);
    }

    public float scroll(String sectionId) {
        Student me = store.student();
        if (me == null) return 0;
        String v = store.db.scalar("SELECT scroll FROM section_progress WHERE student_id = ? AND section_id = ?", me.id, sectionId);
        return v == null ? 0 : Float.parseFloat(v);
    }

    /* ---------------- notes and bookmarks ---------------- */

    public List<ContentValues> notes(String courseId, String sectionId) throws UserException {
        Student me = store.requireStudent();
        if (sectionId != null)
            return store.db.rows("SELECT id, section_id, section_title, text, created_at, updated_at FROM notes WHERE student_id = ? AND section_id = ? ORDER BY created_at DESC", me.id, sectionId);
        return store.db.rows("SELECT id, section_id, section_title, text, created_at, updated_at FROM notes WHERE student_id = ? AND course_id = ? ORDER BY created_at DESC", me.id, courseId);
    }

    public void addNote(String courseId, String sectionId, String sectionTitle, String text) throws UserException {
        Student me = store.requireStudent();
        String t = text == null ? "" : text.trim();
        if (t.isEmpty() || t.length() > 5000) throw new UserException("A note must be 1-5000 characters.");
        String now = LicenseToken.isoNow();
        store.db.exec("INSERT INTO notes (id, student_id, course_id, section_id, section_title, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            Db.newId(), me.id, courseId, sectionId, sectionTitle, t, now, now);
    }

    public void updateNote(String id, String text) throws UserException {
        Student me = store.requireStudent();
        String t = text == null ? "" : text.trim();
        if (t.isEmpty() || t.length() > 5000) throw new UserException("A note must be 1-5000 characters.");
        store.db.exec("UPDATE notes SET text = ?, updated_at = ? WHERE id = ? AND student_id = ?", t, LicenseToken.isoNow(), id, me.id);
    }

    public void deleteNote(String id) throws UserException {
        Student me = store.requireStudent();
        store.db.exec("DELETE FROM notes WHERE id = ? AND student_id = ?", id, me.id);
    }

    public boolean isBookmarked(String sectionId) throws UserException {
        Student me = store.requireStudent();
        return store.db.count("SELECT COUNT(*) FROM bookmarks WHERE student_id = ? AND section_id = ?", me.id, sectionId) > 0;
    }

    public boolean toggleBookmark(String courseId, String sectionId) throws UserException {
        Student me = store.requireStudent();
        if (isBookmarked(sectionId)) {
            store.db.exec("DELETE FROM bookmarks WHERE student_id = ? AND section_id = ?", me.id, sectionId);
            return false;
        }
        store.db.exec("INSERT INTO bookmarks (student_id, course_id, section_id, created_at) VALUES (?, ?, ?, ?)", me.id, courseId, sectionId, LicenseToken.isoNow());
        return true;
    }

    /* ---------------- practice ---------------- */

    public static final class PracticeOutcome {
        public double fraction;
        public boolean correct;
        public double earned;
        public double weight;
        public int scoreDelta;
        public boolean reveal;
    }

    /** Scores a practice answer (scorer-form response); only the first attempt changes the score by default. */
    public PracticeOutcome practiceCheck(String courseId, String questionId, JSONObject response) throws UserException {
        Student me = store.requireStudent();
        store.score.requireCanStudy(me.id);
        JSONObject doc = store.library.load(courseId);
        JSONObject q = findQuestion(doc, questionId);
        if (q == null) throw new UserException("Question not found.");
        Scoring.QuestionResult r = Scoring.scoreQuestion(q, response);
        long previous = store.db.count("SELECT COUNT(*) FROM practice_attempts WHERE student_id = ? AND question_id = ?", me.id, questionId);
        store.db.exec("INSERT INTO practice_attempts (id, student_id, course_id, question_id, correct, fraction, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            Db.newId(), me.id, courseId, questionId, r.correct ? 1 : 0, r.fraction, LicenseToken.isoNow());
        ScoreRules rules = store.score.rules();
        PracticeOutcome o = new PracticeOutcome();
        if (!rules.firstAttemptOnly || previous == 0)
            o.scoreDelta = store.score.apply(me.id, "practice", rules.practicePoints(r.correct), courseId, questionId, (r.correct ? "Practice correct: " : "Practice wrong: ") + q.optString("title"));
        if (previous == 0) store.activity("practice", "Practice: " + q.optString("title"), r.correct ? "Correct" : "Not correct");
        o.fraction = r.fraction;
        o.correct = r.correct;
        o.earned = r.earned;
        o.weight = r.weight;
        o.reveal = store.settings().revealAnswers;
        return o;
    }

    /** Every first answer to this course's questions on this device (practice and submitted assessments). */
    public List<Adaptive.Answer> adaptiveAnswers(String courseId) {
        List<Adaptive.Answer> out = new ArrayList<>();
        for (ContentValues r : store.db.rows("SELECT student_id, question_id, fraction, at FROM practice_attempts WHERE course_id = ?", courseId)) {
            Double f = r.getAsDouble("fraction");
            out.add(new Adaptive.Answer(r.getAsString("student_id"), r.getAsString("question_id"), f == null ? 0 : f, r.getAsString("at")));
        }
        for (ContentValues r : store.db.rows("SELECT student_id, result_json, submitted_at FROM exam_attempts WHERE course_id = ? AND status = 'submitted'", courseId)) {
            try {
                JSONObject fr = new JSONObject(r.getAsString("result_json") == null ? "{}" : r.getAsString("result_json")).optJSONObject("questionFractions");
                if (fr == null) continue;
                java.util.Iterator<String> it = fr.keys();
                while (it.hasNext()) {
                    String q = it.next();
                    out.add(new Adaptive.Answer(r.getAsString("student_id"), q, fr.optDouble(q, 0), r.getAsString("submitted_at")));
                }
            } catch (Exception ignored) {
                // a damaged result adds nothing to the estimates
            }
        }
        return out;
    }

    /**
     * Adaptive practice (core/Adaptive.java): the section's questions in the
     * recommended order, with their hints. The learning score is not affected.
     */
    public Adaptive.Ranking practiceRanking(String courseId, JSONArray questions) throws UserException {
        Student me = store.requireStudent();
        JSONObject doc = store.library.load(courseId);
        Map<String, String> labels = new HashMap<>();
        for (JSONObject q : allQuestions(doc)) labels.put(q.optString("id"), q.optString("difficulty", "medium"));
        Adaptive.Model model = Adaptive.build(adaptiveAnswers(courseId), labels);
        Map<String, Double> best = new HashMap<>();
        for (ContentValues r : store.db.rows("SELECT question_id, MAX(fraction) AS f FROM practice_attempts WHERE student_id = ? AND course_id = ? GROUP BY question_id", me.id, courseId))
            best.put(r.getAsString("question_id"), r.getAsDouble("f") == null ? 0 : r.getAsDouble("f"));
        List<String> ids = new ArrayList<>();
        for (int i = 0; questions != null && i < questions.length(); i++) ids.add(questions.optJSONObject(i).optString("id"));
        return Adaptive.rank(model, me.id, ids, labels, best);
    }

    public int practicedCount(String courseId, JSONArray questions) throws UserException {
        Student me = store.requireStudent();
        int n = 0;
        for (int i = 0; questions != null && i < questions.length(); i++)
            if (store.db.count("SELECT COUNT(*) FROM practice_attempts WHERE student_id = ? AND question_id = ?", me.id, questions.optJSONObject(i).optString("id")) > 0) n++;
        return n;
    }
}
