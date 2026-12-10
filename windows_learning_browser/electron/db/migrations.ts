/**
 * Local database schema of the Learning Explorer (SRS 11, student side).
 *
 * Machine-wide data: imported packages, trusted publishers, licenses, settings.
 * Per-student data (student_id): progress, notes, bookmarks, practice and
 * examination attempts, learning-score events and activities.
 */
export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE students (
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

CREATE TABLE publishers (
  fingerprint TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('file', 'confirmed')),
  trusted_at TEXT NOT NULL
);

CREATE TABLE packages (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL UNIQUE,
  course_title TEXT NOT NULL,
  version INTEGER NOT NULL,
  key_id TEXT NOT NULL,
  publisher_fp TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  header_json TEXT NOT NULL,
  meta_json TEXT,
  imported_at TEXT NOT NULL
);

CREATE TABLE licenses (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  package_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  token TEXT NOT NULL,
  license_type TEXT NOT NULL CHECK (license_type IN ('m', 'f')),
  bind_id TEXT,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  activated_at TEXT NOT NULL,
  number_hint TEXT NOT NULL,
  protected_key TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  last_verified_at TEXT
);
CREATE INDEX idx_licenses_course ON licenses(course_id);

CREATE TABLE course_state (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  last_section_id TEXT,
  last_section_title TEXT,
  last_chapter_title TEXT,
  started_at TEXT NOT NULL,
  last_accessed_at TEXT NOT NULL,
  PRIMARY KEY (student_id, course_id)
);

CREATE TABLE section_progress (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed')),
  scroll REAL NOT NULL DEFAULT 0,
  first_visited_at TEXT NOT NULL,
  completed_at TEXT,
  PRIMARY KEY (student_id, section_id)
);
CREATE INDEX idx_progress_course ON section_progress(student_id, course_id);

CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_notes_section ON notes(student_id, section_id);

CREATE TABLE bookmarks (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (student_id, section_id)
);

CREATE TABLE practice_attempts (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  fraction REAL NOT NULL,
  correct INTEGER NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX idx_practice_q ON practice_attempts(student_id, question_id);

CREATE TABLE exam_attempts (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  package_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'submitted')),
  question_order TEXT NOT NULL,
  responses TEXT NOT NULL DEFAULT '{}',
  flagged TEXT NOT NULL DEFAULT '[]',
  current_index INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  deadline_at TEXT,
  submitted_at TEXT,
  auto_submitted INTEGER NOT NULL DEFAULT 0,
  score REAL,
  total_score REAL,
  percent REAL,
  passed INTEGER,
  result_json TEXT,
  score_delta INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_attempts_student ON exam_attempts(student_id, assessment_id);

CREATE TABLE score_events (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  course_id TEXT,
  ref_id TEXT,
  delta INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  description TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_score_seq ON score_events(student_id, seq);

CREATE TABLE activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_activities_student ON activities(student_id, at);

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
    // Offline synchronisation by file exchange (shared/syncfile.ts, SRS 7.4).
    version: 2,
    sql: `
CREATE TABLE sync_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL CHECK (entity IN ('student', 'license', 'progress', 'result', 'score')),
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  student_id TEXT,
  created_at TEXT NOT NULL,
  exported_at TEXT
);
CREATE INDEX idx_outbox_pending ON sync_outbox(exported_at);

-- License status received from the QR License Generator (.slspstatus files).
-- Keyed by license id and kept when the license is removed, so a revoked
-- license stays blocked if it is activated again.
CREATE TABLE license_server_status (
  license_id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  issuer_fp TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('issued', 'activated', 'deactivated', 'revoked')),
  valid_until TEXT,
  reason TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  issuer_name TEXT NOT NULL DEFAULT '',
  applied_at TEXT NOT NULL
);
`
  },
  {
    // Learning score codes (shared/license.ts, SLSPS2 or SLSPS1): each code id is redeemed once on this device.
    version: 3,
    sql: `
CREATE TABLE score_codes (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  points INTEGER NOT NULL,
  issuer_fp TEXT NOT NULL,
  issuer_name TEXT NOT NULL DEFAULT '',
  issued_at TEXT NOT NULL,
  redeemed_at TEXT NOT NULL
);
`
  },
  {
    // Course lists (.pcs) from the QR License Number Generator (shared/catalog.ts).
    // header_sha256 binds an installed package to the exact header a course list names.
    version: 4,
    sql: `
ALTER TABLE packages ADD COLUMN header_sha256 TEXT;
CREATE TABLE catalog_courses (
  package_id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  title TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL,
  version_label TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  header_sha256 TEXT NOT NULL,
  publisher_fp TEXT NOT NULL,
  issuer_fp TEXT NOT NULL,
  issuer_name TEXT NOT NULL DEFAULT '',
  price REAL,
  currency TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT '',
  imported_at TEXT NOT NULL
);
`
  },
  {
    // Cracked-device detection (services/integrity.ts): every activated license is kept as proof;
    // courses studied before this version form the baseline and are not judged.
    version: 5,
    sql: `
CREATE TABLE license_proof (
  license_id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  token TEXT NOT NULL,
  root_fp TEXT NOT NULL DEFAULT '',
  recorded_at TEXT NOT NULL
);
CREATE INDEX idx_license_proof_course ON license_proof(course_id);
INSERT OR IGNORE INTO license_proof (license_id, course_id, token, root_fp, recorded_at) SELECT id, course_id, token, '', activated_at FROM licenses;
CREATE TABLE integrity_baseline (course_id TEXT PRIMARY KEY);
INSERT OR IGNORE INTO integrity_baseline (course_id)
  SELECT course_id FROM section_progress UNION SELECT course_id FROM practice_attempts UNION SELECT course_id FROM exam_attempts;
`
  }
];
