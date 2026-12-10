/**
 * Data structures of the QR License Number Generator (SRS 8), shared by the
 * main process and the renderer. License tokens use the formats defined in
 * shared/license.ts (SLSP2: issued with a publisher-signed issuer certificate).
 */

export type Timestamp = string;

/* ---------------- administrators ---------------- */

export type Role = 'administrator' | 'operator';

export const ROLE_LABELS: Record<Role, string> = {
  administrator: 'Administrator',
  operator: 'License Operator'
};

/** What each role may do (SRS 10: role-based access control). */
export type Permission = 'licenses' | 'courses' | 'students' | 'reports' | 'settings' | 'users' | 'keys';

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  administrator: ['licenses', 'courses', 'students', 'reports', 'settings', 'users', 'keys'],
  operator: ['licenses', 'students', 'reports']
};

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  status: 'active' | 'disabled';
  createdAt: Timestamp;
  lastLoginAt: Timestamp | null;
}

/* ---------------- issuer keys and certificate ---------------- */

export interface IssuerStatus {
  /** Hex SHA-256 fingerprint of the generator's ECDSA issuer key. */
  issuerFingerprint: string;
  /** Hex SHA-256 fingerprint of the RSA key used for .paukey escrow. */
  escrowFingerprint: string;
  certificate: null | {
    id: string;
    name: string;
    publisherFingerprint: string;
    validFrom: Timestamp;
    validUntil: Timestamp | null;
    courses: string[] | null;
    state: 'valid' | 'expired' | 'not_yet_valid';
    importedAt: Timestamp;
  };
}

/* ---------------- course packages ---------------- */

export type PackageStatus = 'active' | 'inactive';

export interface CoursePackage {
  /** Package id (PauHeader.packageId). */
  id: string;
  courseId: string;
  title: string;
  code: string;
  version: number;
  versionLabel: string;
  fileName: string;
  size: number;
  keyId: string;
  publisherFingerprint: string;
  status: PackageStatus;
  importedAt: Timestamp;
  notes: string;
  /** Sales price of one license for this course (null: not set). */
  price: number | null;
  /** Whether the content key is available (from the .paukey file). */
  hasKey: boolean;
  licenses: number;
}

/* ---------------- licenses ---------------- */

/** Who the license is for. Device binding is chosen separately (machineBound). */
export type LicenseKind = 'standard' | 'teacher' | 'trial' | 'institution';

export const LICENSE_KIND_LABELS: Record<LicenseKind, string> = {
  standard: 'Standard (Student)',
  teacher: 'Teacher',
  trial: 'Trial',
  institution: 'Institution'
};

/**
 * issued      generated, not yet delivered to a device (no QR for device-bound licenses)
 * activated   QR license issued for a device (or for floating use)
 * deactivated suspended by an administrator (no new QR codes)
 * revoked     permanently withdrawn
 * expired     computed: the validity date has passed
 */
export type LicenseStatus = 'issued' | 'activated' | 'deactivated' | 'revoked' | 'expired';

export const LICENSE_STATUS_LABELS: Record<LicenseStatus, string> = {
  issued: 'Issued',
  activated: 'Activated',
  deactivated: 'Deactivated',
  revoked: 'Revoked',
  expired: 'Expired'
};

export interface LicenseRecord {
  id: string;
  number: string;
  packageId: string;
  courseId: string;
  courseTitle: string;
  versionLabel: string;
  kind: LicenseKind;
  /** Bound to one device (SLSP 'm') or usable on any device (SLSP 'f'). */
  machineBound: boolean;
  bindId: string | null;
  studentId: string | null;
  studentNo: string | null;
  studentName: string | null;
  status: LicenseStatus;
  validUntil: Timestamp | null;
  issuedAt: Timestamp;
  activatedAt: Timestamp | null;
  /** SLSP2 QR text, when a QR code has been issued. */
  hasToken: boolean;
  batchId: string | null;
  buyerName: string;
  price: number | null;
  currency: string;
  notes: string;
  revokeReason: string;
}

export interface LicenseFilter {
  search?: string;
  packageId?: string | null;
  courseId?: string | null;
  status?: LicenseStatus | 'all';
  /** 'all' | 'today' | '7d' | '30d' | 'year' */
  period?: string;
  page?: number;
  pageSize?: number;
}

export interface LicensePage {
  rows: LicenseRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export interface GenerateOptions {
  packageId: string;
  kind: LicenseKind;
  quantity: number;
  /** ISO date or null for no expiry. */
  validUntil: string | null;
  bindToDevice: boolean;
  /**
   * Signed purchase requests (SLSP-REQ2...) from Learning Explorers, one per
   * license: each license is bound to the device that made the request (the
   * rest stay unbound). A bare device ID is not accepted.
   */
  requests: string[];
  studentId: string | null;
  prefix: string;
  /** e.g. "SLSP-XXXX-XXXX": every X becomes a random character. */
  format: string;
  buyerName: string;
  price: number | null;
  currency: string;
  notes: string;
}

export interface GenerateResult {
  batchId: string;
  generated: number;
  qrCodes: number;
  licenseIds: string[];
  preview: { licenseId: string; number: string; qrDataUrl: string | null } | null;
}

export interface LicenseDetail extends LicenseRecord {
  token: string | null;
  /** True for an older version 1 QR text: the student also enters the license number once. New licenses are QR-only (false). */
  needsNumber: boolean;
  qrDataUrl: string | null;
  /** Devices that reported this license in their sync files (does not change the status). */
  usage: LicenseUsage[];
}

/** A license activation reported by a Learning Explorer in a .slspsync file. */
export interface LicenseUsage {
  deviceId: string;
  platform: string;
  deviceName: string;
  active: boolean;
  activatedAt: Timestamp | null;
  deactivatedAt: Timestamp | null;
  reportedAt: Timestamp;
}

/** A verified SLSP-REQ2 purchase / rebind request from a Learning Explorer (signed by the device). */
export interface PurchaseRequestInfo {
  code: string;
  deviceId: string;
  courseId: string;
  packageId: string;
  courseTitle: string;
  requestedAt: Timestamp;
  rebindLicenseId: string | null;
  /** The matching active package here, if any. */
  packageKnown: boolean;
  packageTitle: string | null;
  versionLabel: string | null;
  /** True when the request is for an older/newer package of a known course. */
  otherVersion: boolean;
}

/* ---------------- students and devices ---------------- */

export interface Student {
  id: string;
  studentNo: string;
  name: string;
  email: string;
  phone: string;
  organization: string;
  status: 'active' | 'inactive';
  notes: string;
  createdAt: Timestamp;
  licenses: string[];
  devices: number;
}

export interface Device {
  id: string;
  deviceId: string;
  studentId: string | null;
  studentName: string | null;
  label: string;
  status: 'active' | 'blocked';
  firstSeenAt: Timestamp;
  lastSeenAt: Timestamp;
  licenses: number;
  /** From imported sync files ('' / null when the device never sent one). */
  platform: string;
  syncName: string;
  lastSyncAt: Timestamp | null;
  syncedStudents: number;
  syncedResults: number;
  /**
   * When the device's keys were registered (first signed purchase request or
   * sync file); null when unknown. Requests and sync files with other keys
   * are refused until an administrator resets them.
   */
  keysAt: Timestamp | null;
}

/** A student profile synchronised from a Learning Explorer (not a generator student record). */
export interface SyncedStudent {
  id: string;
  deviceId: string;
  platform: string;
  username: string;
  displayName: string;
  updatedAt: Timestamp;
  deleted: boolean;
  lastSyncedAt: Timestamp;
  results: number;
  sectionsCompleted: number;
  learningScore: number | null;
}

/** Result of importing one or more .slspsync files. */
export interface SyncImportSummary {
  files: number;
  filesFailed: number;
  applied: number;
  duplicates: number;
  ignored: number;
  rejected: number;
  /** The first few reasons for rejected changes and failed files. */
  reasons: string[];
  /** Synced students / results added or updated by this import. */
  students: number;
  results: number;
  /** Device IDs that sent the files. */
  devices: string[];
  /** Of those, devices that are blocked here (their reports were still recorded). */
  blockedDevices: string[];
  perFile: Array<{ file: string; deviceId: string | null; ok: boolean; message: string; applied: number; duplicates: number; ignored: number; rejected: number }>;
}

/** Result of exporting a .slspstatus file. */
export interface StatusExportResult {
  file: string;
  entries: number;
  revoked: number;
  deactivated: number;
  reactivated: number;
  /** Licenses of courses outside the generator certificate's course scope (not included). */
  outOfScope: number;
}

/* ---------------- dashboard and reports ---------------- */

export interface LicenseStats {
  total: number;
  activated: number;
  issued: number;
  deactivated: number;
  revoked: number;
  expired: number;
  /** Not yet delivered (issued) = still available to sell. */
  remaining: number;
  courses: number;
}

export interface ActivityItem {
  at: Timestamp;
  operation: string;
  courseTitle: string;
  licenseNumber: string;
  username: string;
  detail: string;
}

export interface DashboardData {
  stats: LicenseStats;
  activities: ActivityItem[];
  issuer: IssuerStatus;
  packages: number;
  students: number;
}

export type ReportType = 'license_summary' | 'course_licenses' | 'student_licenses' | 'devices' | 'sales' | 'score_sales' | 'activity' | 'synced_results' | 'synced_progress';

export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  license_summary: 'License Summary',
  course_licenses: 'Licenses by Course',
  student_licenses: 'Student Licenses',
  devices: 'Devices',
  sales: 'Sales',
  activity: 'License Activity',
  score_sales: 'Score code sales',
  synced_results: 'Learning results (synced)',
  synced_progress: 'Learning progress (synced)'
};

export interface ReportOptions {
  type: ReportType;
  /** 'all' | 'month' | 'quarter' | 'year' | 'last_year' */
  range: string;
  packageId: string | null;
  status: LicenseStatus | 'all';
}

export interface ReportTable {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  totals: Array<string | number> | null;
  generatedAt: Timestamp;
}

export interface ReportOverview {
  stats: LicenseStats;
  /** Licenses generated / activated per month for the last 12 months. */
  monthly: Array<{ label: string; generated: number; activated: number }>;
}

/* ---------------- settings ---------------- */

export type UiLanguage = 'en' | 'zh-CN';

export interface GeneratorSettings {
  organizationName: string;
  administratorName: string;
  language: UiLanguage;
  theme: 'light' | 'dark';
  dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY';
  timeFormat: '24h' | '12h';
  autoBackup: boolean;
  backupEveryDays: number;
  backupDir: string;
  /** License defaults */
  defaultPrefix: string;
  defaultFormat: string;
  defaultValidityDays: number;
  defaultBindToDevice: boolean;
  defaultCurrency: string;
  /** Packages */
  packageDir: string;
  copyPackages: boolean;
  storageQuotaGb: number;
  /** Devices */
  maxDevicesPerStudent: number;
  /** Local update folder (installers copied from a USB stick or share). */
  updateDir: string;
}

export interface StorageInfo {
  dataDir: string;
  packageDir: string;
  backupDir: string;
  databaseBytes: number;
  packageBytes: number;
  quotaBytes: number;
  diskFree: number | null;
  lastBackupAt: Timestamp | null;
}

export interface SystemInfo {
  appVersion: string;
  build: string;
  electron: string;
  chrome: string;
  node: string;
  os: string;
  dataDir: string;
  databaseEncrypted: boolean;
  dbIntegrity: string;
}
