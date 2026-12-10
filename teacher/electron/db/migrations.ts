/** Schema of the Teacher database (PRAGMA user_version tracks the applied version). */
export const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
CREATE TABLE teachers (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  face_template TEXT,
  face_consent_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE exam_results (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  student_name TEXT NOT NULL,
  course_id TEXT NOT NULL,
  course_title TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  assessment_title TEXT NOT NULL,
  score REAL NOT NULL,
  total_score REAL NOT NULL,
  percent REAL NOT NULL,
  passed INTEGER NOT NULL,
  category_scores TEXT NOT NULL,
  question_fractions TEXT NOT NULL,
  question_titles TEXT NOT NULL DEFAULT '{}',
  taken_at TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  UNIQUE (student_id, assessment_id, taken_at)
);
CREATE INDEX idx_results_course ON exam_results (course_id, taken_at);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  detail TEXT NOT NULL DEFAULT ''
);
`
  },
  {
    // Devices whose Learning Explorer reported that it was modified (cracked) in a result file.
    version: 2,
    sql: `
CREATE TABLE cracked_devices (
  machine_id TEXT PRIMARY KEY,
  detected_at TEXT,
  reasons TEXT NOT NULL,
  students TEXT NOT NULL,
  reported_at TEXT NOT NULL
);
`
  },
  {
    // Correct answers per question, sent by the Learning Explorers with the question titles.
    version: 3,
    sql: `ALTER TABLE exam_results ADD COLUMN question_answers TEXT NOT NULL DEFAULT '{}';`
  }
];
