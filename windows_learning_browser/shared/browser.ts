import { AdaptiveHint } from './adaptive';
/**
 * Types of the Windows Learning Browser ("Learning Explorer") shared by the
 * Electron main process and the renderer. Course content types come from
 * domain.ts / pau.ts, which are copied unchanged from the Problem Editor so both
 * applications read the same .pau v1 format.
 */
import { Assessment, AssessmentCategory, Material, Question, QuestionSpec, RichDoc } from './domain';

export type Timestamp = string;

/* ------------------------------------------------------------------ */
/* Students and authentication (SRS 6.2)                               */
/* ------------------------------------------------------------------ */

export interface StudentAccount {
  id: string;
  username: string;
  displayName: string;
  hasFace: boolean;
  faceConsentAt: Timestamp | null;
  createdAt: Timestamp;
  lastLoginAt: Timestamp | null;
}

/** Number of 128-dimension descriptor samples averaged during face enrollment. */
export const FACE_ENROLL_SAMPLES = 3;
export const FACE_DESCRIPTOR_LENGTH = 128;

/* ------------------------------------------------------------------ */
/* Learning score rules (SRS 6.3)                                      */
/* ------------------------------------------------------------------ */

/** SRS 6.3: "When a student starts learning, the initial learning score must be 500 points." */
export const INITIAL_LEARNING_SCORE = 500;

/** Learning score of the signed-in student and whether studying is blocked (score 0 or less). */
export interface ScoreStatus {
  score: number;
  blocked: boolean;
  /** Device ID to give the administrator for a score code. */
  deviceId: string;
  username: string;
  /** Learning Explorer was found modified: learning is locked until an unlock code is entered. */
  cracked?: boolean;
}

export interface ScoreRules {
  minScore: number;
  maxScore: number;
  sectionCompleted: number;
  practiceCorrect: number;
  practiceWrong: number;
  examPassed: number;
  examFailed: number;
  examPerfect: number;
  /** Extra points per percentage point above (or below) the passing percentage, 0 = off. */
  examPercentFactor: number;
  /** Only the first practice attempt / first exam attempt changes the score. */
  firstAttemptOnly: boolean;
}

/**
 * The learning score rules. They are fixed (not editable in Settings). The
 * score may fall to minScore (-100); below SCORE_MIN_TO_STUDY (1, shared/license.ts)
 * the student cannot study until a score code from the QR License Number
 * Generator adds points.
 */
export const DEFAULT_SCORE_RULES: ScoreRules = {
  minScore: -100,
  maxScore: 1000,
  sectionCompleted: 5,
  practiceCorrect: 2,
  practiceWrong: -1,
  examPassed: 20,
  examFailed: -10,
  examPerfect: 10,
  examPercentFactor: 0.5,
  firstAttemptOnly: true
};

export type ScoreEventKind = 'initial' | 'section' | 'practice' | 'exam' | 'adjust';

export interface ScoreEvent {
  id: string;
  at: Timestamp;
  kind: ScoreEventKind;
  courseId: string | null;
  refId: string | null;
  delta: number;
  balance: number;
  description: string;
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export type ThemeMode = 'light' | 'dark' | 'auto';
export type UiLanguage = 'en' | 'zh-CN';

export interface BrowserSettings {
  applicationName: string;
  theme: ThemeMode;
  language: UiLanguage;
  rememberLastCourse: boolean;
  startWithHome: boolean;
  /** Reader font size in percent. */
  fontScale: number;
  /** Folder the imported .pau packages are kept in. */
  coursesDir: string;
  /** Folders scanned by the Downloads page (USB stick, LAN share, ...). */
  watchFolders: string[];
  faceLoginEnabled: boolean;
  /** Maximum euclidean distance between face descriptors accepted as a match. */
  faceThreshold: number;
  /** Show correct answers after checking a practice question. */
  practiceRevealAnswers: boolean;
  scoreRules: ScoreRules;
}

/* ------------------------------------------------------------------ */
/* Library, licenses                                                   */
/* ------------------------------------------------------------------ */

/**
 * 'revoked' / 'deactivated' with serverStatus set: blocked by a license status
 * file from the administrator (shared/syncfile.ts); 'revoked' without it: the
 * license record was deactivated on this device.
 */
export type LicenseState = 'none' | 'active' | 'expired' | 'invalid' | 'revoked' | 'deactivated';

export interface LicenseInfo {
  id: string;
  /** Last 4 characters of the license id, for display. */
  shortId: string;
  courseId: string;
  courseTitle: string;
  packageId: string;
  type: 'machine_bound' | 'floating';
  bindId: string | null;
  boundToThisDevice: boolean;
  issuedAt: Timestamp;
  activatedAt: Timestamp;
  expiresAt: Timestamp | null;
  state: LicenseState;
  stateReason: string;
  lastVerifiedAt: Timestamp | null;
  /** Masked license number of an older (version 1) license, e.g. ****-****-****-7K2Q; null for QR-only licenses. */
  maskedNumber: string | null;
  /** QR-only license (payload version 2): activated by the QR code alone, no license number. */
  qrOnly: boolean;
  /** Last status received from the administrator (.slspstatus file), if any. */
  serverStatus: 'issued' | 'activated' | 'deactivated' | 'revoked' | null;
  serverStatusAt: Timestamp | null;
  serverReason: string;
}

/** Synchronisation state shown in Settings (shared/syncfile.ts). */
export interface SyncStatus {
  deviceId: string;
  deviceName: string;
  pendingChanges: number;
  totalChanges: number;
  lastExportAt: Timestamp | null;
  lastExportFile: string | null;
  lastStatusImport: StatusImportResult | null;
  blockedLicenses: number;
}

export interface StatusImportResult {
  file: string;
  importedAt: Timestamp;
  issuer: string;
  issuedAt: Timestamp;
  total: number;
  /** Entries applied to licenses activated on this device. */
  applied: number;
  /** Ignored: not newer than the status already applied. */
  older: number;
  /** Ignored: the license is not activated on this device (remembered in case it is activated later). */
  unknown: number;
  /** Ignored: course outside the generator certificate's scope, or license of another publisher/course. */
  outOfScope: number;
  /** Courses on this device now blocked by the administrator. */
  blockedCourses: string[];
}

export interface SyncExportResult {
  file: string;
  changes: number;
  all: boolean;
}

export type CourseStatus = 'not_started' | 'in_progress' | 'completed';

export interface CourseCounts {
  chapters: number;
  sections: number;
  questions: number;
  assessments: number;
  assets: number;
}

export interface CourseSummary {
  courseId: string;
  packageId: string;
  title: string;
  code: string;
  description: string;
  author: string;
  versionLabel: string;
  version: number;
  fileName: string;
  size: number;
  importedAt: Timestamp;
  publisherFingerprint: string;
  publisherTrusted: boolean;
  /** Counts are known after the course was unlocked once. */
  counts: CourseCounts | null;
  license: LicenseInfo | null;
  authorized: boolean;
  status: CourseStatus;
  progressPercent: number;
  sectionsCompleted: number;
  chaptersCompleted: number;
  assessmentsTaken: number;
  averagePercent: number | null;
  lastSectionId: string | null;
  lastSectionTitle: string | null;
  lastChapterTitle: string | null;
  lastAccessedAt: Timestamp | null;
  /** Colour index for the course icon. */
  hue: number;
}

export interface ImportOutcome {
  courseId: string;
  title: string;
  packageId: string;
  replaced: boolean;
  /** Set when the publisher is not trusted yet: the student must confirm the fingerprint. */
  untrustedPublisher: { fingerprint: string } | null;
}

export interface PublisherInfo {
  fingerprint: string;
  name: string;
  trustedAt: Timestamp;
  source: 'file' | 'confirmed';
}

/** What the purchase QR code carries: course and device only, never a credential (SRS 8.3). */
export interface PurchaseRequest {
  text: string;
  qrDataUrl: string;
  machineId: string;
  courseId: string;
  courseTitle: string;
  packageId: string;
}

/* ------------------------------------------------------------------ */
/* Course content as delivered to the renderer                          */
/* ------------------------------------------------------------------ */

export type SectionStatus = 'not_started' | 'in_progress' | 'completed';

export interface OutlineSection {
  id: string;
  title: string;
  status: SectionStatus;
  questionCount: number;
  materialCount: number;
}

export interface OutlineChapter {
  id: string;
  title: string;
  sections: OutlineSection[];
}

export interface CourseOutline {
  courseId: string;
  title: string;
  versionLabel: string;
  chapters: OutlineChapter[];
  lastSectionId: string | null;
}

/**
 * A question as the student sees it before answering. Correct answers are
 * removed by the main process (see electron/services/questionView.ts).
 */
export interface StudentQuestion {
  id: string;
  type: Question['type'];
  title: string;
  description: string;
  content: RichDoc;
  weight: number;
  categoryName: string | null;
  difficulty: Question['difficulty'];
  spec: QuestionSpec;
  /** Matching: right-hand items, shown in this order; answers are "distractor:<index>". */
  matchOptions?: string[];
}

export interface SectionView {
  courseId: string;
  chapterId: string;
  chapterTitle: string;
  sectionId: string;
  title: string;
  doc: RichDoc;
  materials: Material[];
  /** Metadata of the assets the materials refer to. */
  assets: Record<string, { kind: string; mimeType: string; fileName: string; size: number }>;
  questions: StudentQuestion[];
  status: SectionStatus;
  bookmarked: boolean;
  prevSectionId: string | null;
  nextSectionId: string | null;
  index: number;
  total: number;
  chapterPercent: number;
  chapterSectionsCompleted: number;
  chapterSectionCount: number;
  practicesCompleted: number;
  practiceCount: number;
  /** Adaptive practice (shared/adaptive.ts): questions are listed in the recommended order. */
  practiceHints: Record<string, AdaptiveHint>;
  assessmentPercent: number | null;
}

export interface PracticeOutcome {
  fraction: number;
  correct: boolean;
  earned: number;
  weight: number;
  scoreDelta: number;
  /** The full question with answers, when the settings allow revealing them. */
  revealed: Question | null;
}

export interface NoteRecord {
  id: string;
  courseId: string;
  sectionId: string;
  sectionTitle: string;
  text: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Assessments                                                         */
/* ------------------------------------------------------------------ */

export interface AssessmentSummary {
  courseId: string;
  courseTitle: string;
  assessment: Pick<Assessment, 'id' | 'title' | 'type' | 'durationMinutes' | 'totalScore' | 'passingScore'>;
  questionCount: number;
  chapterTitle: string | null;
  attempts: number;
  bestPercent: number | null;
  lastPercent: number | null;
  inProgressAttemptId: string | null;
  authorized: boolean;
}

export interface ExamAttemptView {
  attemptId: string;
  courseId: string;
  courseTitle: string;
  chapterTitle: string | null;
  assessmentId: string;
  assessmentTitle: string;
  totalScore: number;
  passingScore: number;
  durationMinutes: number;
  startedAt: Timestamp;
  deadlineAt: Timestamp | null;
  /** Server time when this view was produced, to correct the countdown for clock skew. */
  serverNow: Timestamp;
  status: 'in_progress' | 'submitted';
  questions: StudentQuestion[];
  responses: Record<string, unknown>;
  flagged: string[];
  currentIndex: number;
}

export interface ExamResultView {
  attemptId: string;
  courseId: string;
  courseTitle: string;
  assessmentId: string;
  assessmentTitle: string;
  score: number;
  totalScore: number;
  percent: number;
  passed: boolean;
  passingScore: number;
  submittedAt: Timestamp;
  durationSeconds: number;
  correctCount: number;
  questionCount: number;
  byCategory: Array<{ name: string; percent: number; earned: number; max: number }>;
  strongAreas: string[];
  weakAreas: string[];
  sectionsToReview: string[];
  scoreDelta: number;
  autoSubmitted: boolean;
}

export interface ExamReview extends ExamResultView {
  items: Array<{ question: Question; response: unknown; fraction: number; earned: number; correct: boolean }>;
}

/* ------------------------------------------------------------------ */
/* Reports                                                             */
/* ------------------------------------------------------------------ */

export interface ActivityItem {
  at: Timestamp;
  kind: 'section' | 'exam' | 'practice' | 'license' | 'import' | 'login';
  title: string;
  detail: string;
}

export interface ResultsOverview {
  currentScore: number;
  initialScore: number;
  maxScore: number;
  scoreChange: number;
  passRate: number | null;
  assessmentsTaken: number;
  coursesCompleted: number;
  coursesInProgress: number;
  ability: Array<{ name: string; percent: number }>;
  trend: Array<{ label: string; value: number; at: Timestamp }>;
  recentResults: ExamResultView[];
  coursePerformance: Array<{ courseId: string; title: string; progressPercent: number; averagePercent: number | null; assessments: number; hue: number }>;
  summary: { strongest: string | null; weakest: string | null; recommendation: string };
  scoreEvents: ScoreEvent[];
}

export interface HomeData {
  student: { displayName: string; username: string };
  stats: { courses: number; inProgress: number; assessments: number; averagePercent: number | null; currentScore: number };
  continueCourse: CourseSummary | null;
  courses: CourseSummary[];
  progress: { overallPercent: number; coursesCompleted: number; coursesTotal: number; chaptersCompleted: number; chaptersTotal: number; assessmentsTaken: number };
  activities: ActivityItem[];
}

export interface DownloadItem {
  path: string;
  fileName: string;
  folder: string;
  size: number;
  modifiedAt: Timestamp;
  courseId: string | null;
  title: string;
  versionLabel: string;
  version: number;
  state: 'new' | 'installed' | 'update' | 'older' | 'invalid';
  error: string | null;
}

export interface StorageInfo {
  coursesDir: string;
  dataDir: string;
  coursesBytes: number;
  dataBytes: number;
  cacheBytes: number;
  diskFree: number | null;
  diskTotal: number | null;
}

export interface SystemInfo {
  appVersion: string;
  build: string;
  electron: string;
  chrome: string;
  node: string;
  os: string;
  arch: string;
  machineId: string;
  dataDir: string;
  coursesDir: string;
  dbIntegrity: string;
  databaseEncrypted: boolean;
  courses: number;
  licenses: number;
}

export interface AuditEntry {
  at: Timestamp;
  username: string;
  action: string;
  detail: string;
}

/** Category info for practice and exam rendering. */
export type { AssessmentCategory };
