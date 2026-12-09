package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.ScoreRules;
import com.selfstudy.learningexplorer.core.UserException;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Course summaries, the dashboard and the learning report (student progress, SRS 7.2). */
public final class Reports {
    private final Store store;

    Reports(Store store) {
        this.store = store;
    }

    public static final class CourseSummary {
        public String courseId;
        public String title;
        public String code;
        public String description;
        public String author;
        public String versionLabel;
        public int chapters;
        public int sections;
        public int sectionsCompleted;
        public int chaptersCompleted;
        public int progressPercent;
        /** not_started | in_progress | completed */
        public String status;
        /** active | expired | invalid | none | untrusted */
        public String license;
        public String licenseReason;
        public String lastSectionId;
        public String lastSectionTitle;
        public String lastChapterTitle;
        public int assessmentsTaken;
        public Double averagePercent;
        public long fileSize;
        public String importedAt;
        public boolean trusted;
        public String publisherFingerprint;
    }

    public List<CourseSummary> courses() throws UserException {
        Student me = store.requireStudent();
        List<CourseSummary> out = new ArrayList<>();
        for (Library.Pkg p : store.library.packages()) {
            CourseSummary c = new CourseSummary();
            c.courseId = p.courseId;
            c.title = p.title;
            c.versionLabel = p.versionLabel;
            c.fileSize = p.fileSize;
            c.importedAt = p.importedAt;
            c.publisherFingerprint = p.publisherFp;
            c.trusted = store.library.isTrusted(p.publisherFp);
            Licenses.Info lic = store.licenses.status(p.courseId);
            c.license = !c.trusted ? "untrusted" : lic == null ? "none" : lic.state;
            c.licenseReason = !c.trusted ? "The publisher of this course is not trusted yet." : lic == null ? "No license is activated for this course." : lic.reason;
            // Course facts are recorded the first time an authorised course is opened.
            if (p.meta == null && LicenseToken.ACTIVE.equals(c.license)) {
                try {
                    store.library.load(p.courseId);
                    p = store.library.find(p.courseId);
                } catch (UserException ignored) {
                    // shown as locked
                }
            }
            JSONObject m = p.meta == null ? new JSONObject() : p.meta;
            c.code = m.optString("code");
            c.description = m.optString("description");
            c.author = m.optString("author");
            if (!m.optString("versionLabel").isEmpty()) c.versionLabel = m.optString("versionLabel");
            c.chapters = m.optInt("chapters");
            c.sections = m.optInt("sections");
            Map<String, String> st = new LinkedHashMap<>();
            for (ContentValues r : store.db.rows("SELECT section_id, status FROM section_progress WHERE student_id = ? AND course_id = ?", me.id, p.courseId))
                st.put(r.getAsString("section_id"), r.getAsString("status"));
            JSONArray chapterSections = m.optJSONArray("chapterSections");
            for (int i = 0; chapterSections != null && i < chapterSections.length(); i++) {
                JSONArray ids = chapterSections.optJSONArray(i);
                int done = 0;
                for (int k = 0; ids != null && k < ids.length(); k++) if (Learning.COMPLETED.equals(st.get(ids.optString(k)))) done++;
                c.sectionsCompleted += done;
                if (ids != null && ids.length() > 0 && done == ids.length()) c.chaptersCompleted++;
            }
            // Rounded down: 199 of 200 sections is 99 %, not a misleading 100 % "In Progress".
            c.progressPercent = c.sections > 0 ? (int) (100L * c.sectionsCompleted / c.sections) : 0;
            c.status = c.sections > 0 && c.sectionsCompleted == c.sections ? Learning.COMPLETED : st.isEmpty() ? Learning.NOT_STARTED : Learning.IN_PROGRESS;
            ContentValues cs = store.db.row("SELECT last_section_id, last_section_title, last_chapter_title FROM course_state WHERE student_id = ? AND course_id = ?", me.id, p.courseId);
            if (cs != null) {
                c.lastSectionId = cs.getAsString("last_section_id");
                c.lastSectionTitle = cs.getAsString("last_section_title");
                c.lastChapterTitle = cs.getAsString("last_chapter_title");
            }
            ContentValues ex = store.db.row("SELECT COUNT(*) AS n, AVG(percent) AS p FROM exam_attempts WHERE student_id = ? AND course_id = ? AND status = 'submitted'", me.id, p.courseId);
            c.assessmentsTaken = ex.getAsInteger("n");
            c.averagePercent = ex.getAsDouble("p");
            out.add(c);
        }
        return out;
    }

    public static final class Dashboard {
        public int courses;
        public int inProgress;
        public int completed;
        public int assessments;
        public int score;
        public int initialScore = ScoreRules.INITIAL_SCORE;
        public int overallPercent;
        public CourseSummary continueCourse;
        public List<ContentValues> activities = new ArrayList<>();
    }

    public Dashboard dashboard() throws UserException {
        Student me = store.requireStudent();
        Dashboard d = new Dashboard();
        List<CourseSummary> list = courses();
        int sections = 0;
        int done = 0;
        String latest = null;
        for (CourseSummary c : list) {
            d.courses++;
            if (Learning.IN_PROGRESS.equals(c.status)) d.inProgress++;
            if (Learning.COMPLETED.equals(c.status)) d.completed++;
            sections += c.sections;
            done += c.sectionsCompleted;
        }
        String last = store.db.scalar("SELECT course_id FROM course_state WHERE student_id = ? ORDER BY updated_at DESC LIMIT 1", me.id);
        for (CourseSummary c : list) if (c.courseId.equals(last) && !Learning.COMPLETED.equals(c.status)) d.continueCourse = c;
        if (d.continueCourse == null)
            for (CourseSummary c : list)
                if (LicenseToken.ACTIVE.equals(c.license) && !Learning.COMPLETED.equals(c.status) && latest == null) {
                    d.continueCourse = c;
                    latest = c.courseId;
                }
        d.assessments = (int) store.db.count("SELECT COUNT(*) FROM exam_attempts WHERE student_id = ? AND status = 'submitted'", me.id);
        d.score = store.score.current(me.id);
        d.overallPercent = sections > 0 ? (int) (100L * done / sections) : 0;
        d.activities = activities(8);
        return d;
    }

    public List<ContentValues> activities(int limit) throws UserException {
        Student me = store.requireStudent();
        return store.db.rows("SELECT kind, title, detail, at FROM activities WHERE student_id = ? ORDER BY id DESC LIMIT " + Math.max(1, limit), me.id);
    }

    public static final class Overview {
        public int score;
        public int initialScore = ScoreRules.INITIAL_SCORE;
        public int maxScore;
        public Double passRate;
        public int assessmentsTaken;
        public Double averagePercent;
        /** Ability (category) name -> average percent over all results. */
        public Map<String, Double> abilities = new LinkedHashMap<>();
        public List<Integer> trend = new ArrayList<>();
        public List<Exams.Result> results = new ArrayList<>();
        public List<ContentValues> scoreEvents = new ArrayList<>();
        public String strongest;
        public String weakest;
    }

    public Overview overview() throws UserException {
        Student me = store.requireStudent();
        Overview o = new Overview();
        o.score = store.score.current(me.id);
        o.maxScore = store.score.rules().maxScore;
        o.results = store.exams.history();
        o.assessmentsTaken = o.results.size();
        if (!o.results.isEmpty()) {
            int passed = 0;
            double sum = 0;
            Map<String, double[]> acc = new LinkedHashMap<>();
            for (Exams.Result r : o.results) {
                if (r.passed) passed++;
                sum += r.percent;
                for (int i = 0; i < r.byCategory.length(); i++) {
                    JSONObject c = r.byCategory.optJSONObject(i);
                    double[] a = acc.get(c.optString("name"));
                    if (a == null) acc.put(c.optString("name"), a = new double[2]);
                    a[0] += c.optDouble("percent");
                    a[1] += 1;
                }
            }
            o.passRate = Math.round(1000.0 * passed / o.results.size()) / 10.0;
            o.averagePercent = Math.round(10.0 * sum / o.results.size()) / 10.0;
            for (Map.Entry<String, double[]> e : acc.entrySet()) {
                if ("Uncategorized".equals(e.getKey()) && acc.size() > 1) continue;
                o.abilities.put(e.getKey(), Math.round(10.0 * e.getValue()[0] / e.getValue()[1]) / 10.0);
            }
            String best = null;
            String worst = null;
            for (Map.Entry<String, Double> e : o.abilities.entrySet()) {
                if (best == null || e.getValue() > o.abilities.get(best)) best = e.getKey();
                if (worst == null || e.getValue() < o.abilities.get(worst)) worst = e.getKey();
            }
            if (best != null && !best.equals(worst) && o.abilities.get(best) > o.abilities.get(worst)) {
                o.strongest = best;
                o.weakest = worst;
            }
        }
        o.scoreEvents = store.score.events(me.id, 100);
        List<ContentValues> chrono = store.db.rows("SELECT balance FROM score_events WHERE student_id = ? ORDER BY seq", me.id);
        int step = Math.max(1, (chrono.size() + 11) / 12);
        for (int i = 0; i < chrono.size(); i++) if (i % step == 0 || i == chrono.size() - 1) o.trend.add(chrono.get(i).getAsInteger("balance"));
        return o;
    }
}
