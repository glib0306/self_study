/**
 * Local SQLite schema of the Problem Editor. Migrations are append-only:
 * never edit a released migration, add a new one. The version is kept in
 * PRAGMA user_version.
 *
 * JSON columns hold the shapes defined in shared/domain.ts.
 */
export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(username) BETWEEN 3 AND 40),
  display_name  TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL CHECK (role IN ('administrator', 'course_creator')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE courses (
  id             TEXT PRIMARY KEY,
  code           TEXT NOT NULL DEFAULT '',
  title          TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description    TEXT NOT NULL DEFAULT '',
  author         TEXT NOT NULL DEFAULT '',
  objectives     TEXT NOT NULL DEFAULT '[]',
  language       TEXT NOT NULL DEFAULT 'en',
  cover_asset_id TEXT,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_progress', 'ready', 'published')),
  version_label  TEXT NOT NULL DEFAULT '1.0.0',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  published_at   TEXT
);

CREATE TABLE chapters (
  id         TEXT PRIMARY KEY,
  course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title      TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_chapters_course ON chapters(course_id, position);

CREATE TABLE sections (
  id         TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  title      TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  position   INTEGER NOT NULL,
  doc        TEXT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_sections_chapter ON sections(chapter_id, position);

CREATE TABLE section_revisions (
  id         TEXT PRIMARY KEY,
  section_id TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  doc        TEXT NOT NULL,
  saved_at   TEXT NOT NULL,
  saved_by   TEXT NOT NULL
);
CREATE INDEX idx_revisions_section ON section_revisions(section_id, saved_at);

CREATE TABLE asset_folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL
);

CREATE TABLE assets (
  id         TEXT PRIMARY KEY,
  folder_id  TEXT REFERENCES asset_folders(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('image', 'audio', 'video', 'animation', 'code', 'zip', 'document', 'other')),
  file_name  TEXT NOT NULL,
  mime_type  TEXT NOT NULL,
  size       INTEGER NOT NULL CHECK (size >= 0),
  sha256     TEXT NOT NULL,
  width      INTEGER,
  height     INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_assets_kind ON assets(kind);
CREATE INDEX idx_assets_sha ON assets(sha256);

CREATE TABLE materials (
  id         TEXT PRIMARY KEY,
  section_id TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('code', 'media', 'attachment')),
  title      TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  position   INTEGER NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_materials_section ON materials(section_id, position);

CREATE TABLE assessment_categories (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 100),
  description TEXT NOT NULL DEFAULT '',
  builtin     INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  created_at  TEXT NOT NULL
);

CREATE TABLE questions (
  id           TEXT PRIMARY KEY,
  section_id   TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('fill_blank', 'matching', 'multiple_choice', 'single_choice',
                                             'figure_selection', 'audio_listening', 'jigsaw')),
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description  TEXT NOT NULL DEFAULT '',
  content      TEXT NOT NULL,
  weight       REAL NOT NULL CHECK (weight > 0),
  category_id  TEXT REFERENCES assessment_categories(id) ON DELETE SET NULL,
  difficulty   TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  scoring_mode TEXT NOT NULL DEFAULT 'all_or_nothing' CHECK (scoring_mode IN ('all_or_nothing', 'partial')),
  tags         TEXT NOT NULL DEFAULT '[]',
  spec         TEXT NOT NULL,
  position     INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX idx_questions_section ON questions(section_id, position);

CREATE TABLE question_sections (
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  section_id  TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  PRIMARY KEY (question_id, section_id)
);

CREATE TABLE assessments (
  id               TEXT PRIMARY KEY,
  course_id        TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title            TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  type             TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  total_score      REAL NOT NULL DEFAULT 100,
  passing_score    REAL NOT NULL DEFAULT 60,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  scoring_method   TEXT NOT NULL DEFAULT 'weight' CHECK (scoring_method IN ('weight', 'category', 'comprehensive')),
  category_weights TEXT NOT NULL DEFAULT '[]',
  question_ids     TEXT NOT NULL DEFAULT '[]',
  shuffle          INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_assessments_course ON assessments(course_id);

CREATE TABLE packages (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  version_label TEXT NOT NULL,
  file_path     TEXT NOT NULL,
  size          INTEGER NOT NULL,
  sha256        TEXT NOT NULL,
  key_id        TEXT NOT NULL,
  auth_mode     TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('draft', 'published')),
  counts        TEXT NOT NULL,
  verified      INTEGER NOT NULL DEFAULT 0,
  built_at      TEXT NOT NULL,
  built_by      TEXT NOT NULL
);
CREATE INDEX idx_packages_course ON packages(course_id, built_at);

-- Content encryption keys of built packages, protected with OS secure storage (DPAPI).
CREATE TABLE course_keys (
  key_id        TEXT PRIMARY KEY,
  package_id    TEXT NOT NULL,
  course_id     TEXT NOT NULL,
  protected_key TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE licenses (
  id             TEXT PRIMARY KEY,
  license_number TEXT NOT NULL UNIQUE,
  course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  package_id     TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  license_type   TEXT NOT NULL CHECK (license_type IN ('machine_bound', 'floating')),
  bind_id        TEXT,
  status         TEXT NOT NULL CHECK (status IN ('unbound', 'inactive', 'activated', 'revoked')),
  valid_until    TEXT,
  buyer_name     TEXT NOT NULL DEFAULT '',
  buyer_contact  TEXT NOT NULL DEFAULT '',
  price          REAL NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL DEFAULT 'USD',
  notes          TEXT NOT NULL DEFAULT '',
  qr_payload     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  activated_at   TEXT,
  revoked_at     TEXT
);
CREATE INDEX idx_licenses_course ON licenses(course_id, created_at);

CREATE TABLE exam_results (
  id                 TEXT PRIMARY KEY,
  student_id         TEXT NOT NULL,
  student_name       TEXT NOT NULL,
  course_id          TEXT NOT NULL,
  course_title       TEXT NOT NULL,
  assessment_id      TEXT NOT NULL,
  assessment_title   TEXT NOT NULL,
  score              REAL NOT NULL,
  total_score        REAL NOT NULL,
  percent            REAL NOT NULL,
  passed             INTEGER NOT NULL,
  category_scores    TEXT NOT NULL DEFAULT '[]',
  question_fractions TEXT NOT NULL DEFAULT '{}',
  taken_at           TEXT NOT NULL,
  imported_at        TEXT NOT NULL
);
CREATE INDEX idx_results_course ON exam_results(course_id, taken_at);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  username    TEXT NOT NULL,
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT,
  detail      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_audit_at ON audit_log(at);
`
  },
  {
    /**
     * Device keys (shared/license.ts "Device keys"): the encryption public key
     * (base64 of the raw P-256 point) of the Learning Explorer installation a
     * machine-bound license is bound to, taken from its signed purchase request
     * (SLSP-REQ2). Machine-bound licenses are issued encrypted to it (version 3).
     */
    version: 2,
    sql: `
ALTER TABLE licenses ADD COLUMN device_key TEXT;
`
  },
  {
    // Sign-in lockout kept in the database, so restarting the editor does not reset it.
    version: 3,
    sql: `
ALTER TABLE users ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN lockouts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until TEXT;
`
  }
];
