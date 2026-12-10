/**
 * Database schema of the QR License Number Generator (SRS 8, 11): course
 * packages and their content keys (DPAPI-protected), licenses and batches,
 * students, devices, purchase requests, administrator accounts, license
 * activity and the audit log. The database file itself is encrypted at rest
 * (secureStore.databaseCodec).
 */
export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('administrator', 'operator')),
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE packages (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  title TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL,
  version_label TEXT NOT NULL,
  file_name TEXT NOT NULL,
  stored_path TEXT,
  size INTEGER NOT NULL,
  header_json TEXT NOT NULL,
  key_id TEXT NOT NULL,
  protected_cek TEXT,
  publisher_fp TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  notes TEXT NOT NULL DEFAULT '',
  imported_at TEXT NOT NULL
);
CREATE INDEX idx_packages_course ON packages(course_id);

CREATE TABLE students (
  id TEXT PRIMARY KEY,
  student_no TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  organization TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
  student_id TEXT REFERENCES students(id) ON DELETE SET NULL,
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE batches (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  options_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE TABLE licenses (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  package_id TEXT NOT NULL REFERENCES packages(id),
  kind TEXT NOT NULL CHECK (kind IN ('standard', 'teacher', 'trial', 'institution')),
  machine_bound INTEGER NOT NULL DEFAULT 1,
  bind_id TEXT,
  student_id TEXT REFERENCES students(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('issued', 'activated', 'deactivated', 'revoked')),
  valid_until TEXT,
  issued_at TEXT NOT NULL,
  activated_at TEXT,
  token TEXT,
  token_issued_at TEXT,
  batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
  buyer_name TEXT NOT NULL DEFAULT '',
  price REAL,
  currency TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  revoke_reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_licenses_package ON licenses(package_id);
CREATE INDEX idx_licenses_student ON licenses(student_id);
CREATE INDEX idx_licenses_bind ON licenses(bind_id);
CREATE INDEX idx_licenses_issued ON licenses(issued_at);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  device_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  package_id TEXT NOT NULL,
  course_title TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  license_id TEXT
);

CREATE TABLE activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  username TEXT NOT NULL,
  operation TEXT NOT NULL,
  course_title TEXT NOT NULL DEFAULT '',
  license_number TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_activities_at ON activities(at);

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
    /**
     * Offline synchronisation by file exchange (shared/syncfile.ts): data
     * imported from the Learning Explorers' .slspsync files, and what the
     * .slspstatus export needs.
     */
    version: 2,
    sql: `
-- Every change of an imported sync file, once per device (idempotent imports).
CREATE TABLE sync_applied (
  device_id TEXT NOT NULL COLLATE NOCASE,
  change_id INTEGER NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'ignored', 'rejected')),
  reason TEXT NOT NULL DEFAULT '',
  applied_at TEXT NOT NULL,
  PRIMARY KEY (device_id, change_id)
);

-- Student profiles of the Learning Explorers (never passwords or face data).
-- A student id belongs to the device that first reported it.
CREATE TABLE sync_students (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL COLLATE NOCASE,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  first_synced_at TEXT NOT NULL,
  last_synced_at TEXT NOT NULL
);
CREATE INDEX idx_sync_students_device ON sync_students(device_id);

-- Section progress: monotonic per student and section.
CREATE TABLE sync_progress (
  student_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  device_id TEXT NOT NULL COLLATE NOCASE,
  status TEXT NOT NULL CHECK (status IN ('not_started', 'in_progress', 'completed')),
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (student_id, section_id)
);
CREATE INDEX idx_sync_progress_course ON sync_progress(course_id);

-- Submitted assessment attempts: immutable, keyed by attempt id.
CREATE TABLE sync_results (
  attempt_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL COLLATE NOCASE,
  student_id TEXT,
  student_key TEXT NOT NULL,
  student_name TEXT NOT NULL,
  course_id TEXT NOT NULL,
  course_title TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  assessment_title TEXT NOT NULL,
  score REAL NOT NULL,
  total_score REAL NOT NULL,
  percent REAL NOT NULL,
  passed INTEGER NOT NULL,
  taken_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  imported_at TEXT NOT NULL
);
CREATE INDEX idx_sync_results_student ON sync_results(student_id);
CREATE INDEX idx_sync_results_taken ON sync_results(taken_at);

-- Learning-score events: append-only, keyed by event id; the balance of the
-- student's event with the highest seq is the current learning score.
CREATE TABLE sync_score_events (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  device_id TEXT NOT NULL COLLATE NOCASE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  delta INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  course_id TEXT,
  ref_id TEXT,
  description TEXT NOT NULL,
  at TEXT NOT NULL,
  imported_at TEXT NOT NULL
);
CREATE INDEX idx_sync_score_student ON sync_score_events(student_id, seq);

-- License activations reported by devices. Never changes licenses.status.
CREATE TABLE license_usage (
  license_id TEXT NOT NULL,
  device_id TEXT NOT NULL COLLATE NOCASE,
  course_id TEXT NOT NULL,
  package_id TEXT,
  type TEXT,
  student_id TEXT,
  active INTEGER NOT NULL,
  activated_at TEXT,
  deactivated_at TEXT,
  last_change_id INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (license_id, device_id)
);

-- Devices seen in sync files.
ALTER TABLE devices ADD COLUMN platform TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN sync_name TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN last_sync_at TEXT;

-- When a license was last deactivated: an activated license with a value here
-- was re-activated and goes into the status file so devices unblock it.
ALTER TABLE licenses ADD COLUMN last_deactivated_at TEXT;
UPDATE licenses SET last_deactivated_at = (
  SELECT MAX(a.at) FROM activities a WHERE a.license_number = licenses.number AND a.operation = 'Deactivate License'
);
UPDATE licenses SET last_deactivated_at = updated_at WHERE status = 'deactivated' AND last_deactivated_at IS NULL;
`
  },
  {
    /**
     * Device keys (shared/license.ts "Device keys"): the public encryption and
     * signing keys of a Learning Explorer installation (base64 of the raw P-256
     * points), registered on first use from a signed purchase request or sync
     * file. Device-bound licenses are encrypted to enc_key; sync files must be
     * signed with sign_key.
     */
    version: 3,
    sql: `
ALTER TABLE devices ADD COLUMN enc_key TEXT;
ALTER TABLE devices ADD COLUMN sign_key TEXT;
ALTER TABLE devices ADD COLUMN keys_at TEXT;
`
  },
  {
    /** Learning score codes (shared/license.ts, SLSPS2 or SLSPS1) for students whose learning score fell to 0 or less. */
    version: 4,
    sql: `
CREATE TABLE score_codes (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  username TEXT,
  points INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL,
  issued_by TEXT NOT NULL,
  issued_at TEXT NOT NULL
);
CREATE INDEX idx_score_codes_device ON score_codes(device_id, issued_at);
`
  },
  {
    /** Course price (used for the licenses issued from the Courses page) and score code sales. */
    version: 5,
    sql: `
ALTER TABLE packages ADD COLUMN price REAL;
ALTER TABLE score_codes ADD COLUMN price REAL;
ALTER TABLE score_codes ADD COLUMN currency TEXT NOT NULL DEFAULT '';
`
  },
  {
    /**
     * Deleted course packages: a package that already has licenses is hidden
     * (deleted_at) instead of removed, so its licenses and sales stay in
     * Manage Licenses and Reports. Its stored file and content key are erased.
     */
    version: 6,
    sql: `
ALTER TABLE packages ADD COLUMN deleted_at TEXT;
`
  }
];
