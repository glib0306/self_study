/**
 * Domain model of the Problem Editor, shared by the Electron main process and the
 * renderer. The content parts of it are written (encrypted) into .pau packages,
 * so the Learning Browsers (Windows and Android) read exactly these structures.
 *
 * Hierarchy (SRS 3.2): Course > Chapter > Section > { section document, learning
 * materials (code, media, ZIP), examination questions }.
 */

/** ISO-8601 timestamp in UTC. */
export type Timestamp = string;

/* ------------------------------------------------------------------ */
/* Users and roles (SRS 10: role-based access control)                 */
/* ------------------------------------------------------------------ */

export type Role = 'administrator' | 'course_creator';
export type UserStatus = 'active' | 'disabled';

export const ROLE_LABELS: Record<Role, string> = {
  administrator: 'Administrator',
  course_creator: 'Course Creator'
};

export type Permission =
  | 'content'
  | 'questions'
  | 'assessments'
  | 'media'
  | 'packages'
  | 'licenses'
  | 'reports'
  | 'settings'
  | 'users'
  | 'backup';

export const PERMISSION_LABELS: Record<Permission, string> = {
  content: 'Courses and content',
  questions: 'Question bank',
  assessments: 'Assessments',
  media: 'Media and files',
  packages: 'Build and export packages',
  licenses: 'Licensing (QR) and sales',
  reports: 'Reports',
  settings: 'System settings',
  users: 'Users and access',
  backup: 'Backup, restore and maintenance'
};

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  administrator: ['content', 'questions', 'assessments', 'media', 'packages', 'licenses', 'reports', 'settings', 'users', 'backup'],
  course_creator: ['content', 'questions', 'assessments', 'media', 'packages', 'reports']
};

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  status: UserStatus;
  createdAt: Timestamp;
  lastLoginAt: Timestamp | null;
}

/* ------------------------------------------------------------------ */
/* Courses                                                             */
/* ------------------------------------------------------------------ */

export type CourseStatus = 'draft' | 'in_progress' | 'ready' | 'published';

export const COURSE_STATUS_LABELS: Record<CourseStatus, string> = {
  draft: 'Draft',
  in_progress: 'In Progress',
  ready: 'Ready to Export',
  published: 'Published'
};

export interface Course {
  id: string;
  code: string;
  title: string;
  description: string;
  author: string;
  objectives: string[];
  /** BCP-47 language tag of the content, e.g. "en". */
  language: string;
  coverAssetId: string | null;
  status: CourseStatus;
  /** Semantic version of the next package, e.g. "1.0.0". */
  versionLabel: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  publishedAt: Timestamp | null;
}

export interface Chapter {
  id: string;
  courseId: string;
  title: string;
  position: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/**
 * A ProseMirror/TipTap JSON node. Text, tables, formulas (nodes "mathInline" /
 * "mathBlock" with attribute latex), pictures (node "image" with attribute
 * assetId), styled code blocks (node "codeBlock" with attribute language) and
 * lists all live inside a RichDoc.
 */
export interface RichNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
}

export interface RichDoc extends RichNode {
  type: 'doc';
}

export function emptyDoc(): RichDoc {
  return { type: 'doc', content: [{ type: 'paragraph' }] };
}

export interface Section {
  id: string;
  chapterId: string;
  title: string;
  position: number;
  /** The section's main learning document. */
  doc: RichDoc;
  tags: string[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface SectionRevision {
  id: string;
  sectionId: string;
  title: string;
  savedAt: Timestamp;
  savedBy: string;
  sizeBytes: number;
}

/* ------------------------------------------------------------------ */
/* Media library                                                        */
/* ------------------------------------------------------------------ */

export type AssetKind = 'image' | 'audio' | 'video' | 'animation' | 'code' | 'zip' | 'document' | 'other';

export const ASSET_KIND_LABELS: Record<AssetKind, string> = {
  image: 'Images',
  audio: 'Audio',
  video: 'Video',
  animation: 'Animations',
  code: 'Source Code',
  zip: 'ZIP Attachments',
  document: 'Documents',
  other: 'Other Files'
};

export const ASSET_KINDS: AssetKind[] = ['image', 'audio', 'video', 'animation', 'code', 'zip', 'document', 'other'];

export interface AssetFolder {
  id: string;
  name: string;
  createdAt: Timestamp;
}

export interface Asset {
  id: string;
  folderId: string | null;
  kind: AssetKind;
  fileName: string;
  mimeType: string;
  size: number;
  /** Hex SHA-256 of the stored bytes. */
  sha256: string;
  width: number | null;
  height: number | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** URL scheme under which the editor UI loads stored assets. */
export const ASSET_SCHEME = 'pe-asset';

export function assetUrl(assetId: string): string {
  return ASSET_SCHEME + '://asset/' + assetId;
}

/* ------------------------------------------------------------------ */
/* Learning materials attached to a section                              */
/* ------------------------------------------------------------------ */

export type MaterialKind = 'code' | 'media' | 'attachment';

export const CODE_LANGUAGES = ['python', 'javascript', 'java', 'cpp', 'c', 'html', 'css', 'sql', 'text'] as const;
export type CodeLanguage = typeof CODE_LANGUAGES[number];

export const CODE_LANGUAGE_LABELS: Record<CodeLanguage, string> = {
  python: 'Python',
  javascript: 'JavaScript',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  html: 'HTML',
  css: 'CSS',
  sql: 'SQL',
  text: 'Plain text'
};

/** Languages the editor can execute (SRS 3.5). Java needs a configured JDK. */
export const RUNNABLE_LANGUAGES: ReadonlyArray<CodeLanguage> = ['python', 'javascript', 'java', 'html'];

export interface CodeStyle {
  theme: 'light' | 'dark';
  lineNumbers: boolean;
  fontSize: number;
}

export interface CodeBody {
  kind: 'code';
  language: CodeLanguage;
  source: string;
  style: CodeStyle;
  /** Whether students may run the code in the Learning Browser. */
  runnable: boolean;
  caption: string;
}

/** Pictures, animations (GIF/WebP/APNG/Lottie-free formats), video and audio. */
export interface MediaBody {
  kind: 'media';
  assetId: string | null;
  caption: string;
  loop: boolean;
  autoplay: boolean;
}

export interface AttachmentBody {
  kind: 'attachment';
  assetId: string | null;
  description: string;
  validation: ZipValidation | null;
}

export type MaterialBody = CodeBody | MediaBody | AttachmentBody;

export interface Material {
  id: string;
  sectionId: string;
  kind: MaterialKind;
  title: string;
  position: number;
  body: MaterialBody;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export function defaultMaterialBody(kind: MaterialKind): MaterialBody {
  switch (kind) {
    case 'code':
      return {
        kind: 'code',
        language: 'python',
        source: '',
        style: { theme: 'dark', lineNumbers: true, fontSize: 14 },
        runnable: true,
        caption: ''
      };
    case 'media':
      return { kind: 'media', assetId: null, caption: '', loop: true, autoplay: false };
    case 'attachment':
      return { kind: 'attachment', assetId: null, description: '', validation: null };
  }
}

/* ------------------------------------------------------------------ */
/* ZIP attachments (SRS 3.6)                                           */
/* ------------------------------------------------------------------ */

export interface ZipEntryInfo {
  name: string;
  size: number;
  compressedSize: number;
  isDirectory: boolean;
}

export interface ZipValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  fileName: string;
  fileSize: number;
  sha256: string;
  entryCount: number;
  totalUncompressedSize: number;
  /** First entries of the archive (capped) for display. */
  entries: ZipEntryInfo[];
  validatedAt: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Questions (SRS 4)                                                   */
/* ------------------------------------------------------------------ */

export interface AssessmentCategory {
  id: string;
  name: string;
  description: string;
  /** Built-in categories from SRS 4.3 cannot be deleted. */
  builtin: boolean;
}

export const BUILTIN_CATEGORIES: ReadonlyArray<{ id: string; name: string; description: string }> = [
  { id: 'cat-application', name: 'Application Ability', description: 'Applying knowledge to practical problems.' },
  { id: 'cat-creativity', name: 'Creativity', description: 'Original and divergent problem solving.' },
  { id: 'cat-theory', name: 'Theoretical Ability', description: 'Understanding of concepts and principles.' },
  { id: 'cat-math', name: 'Mathematical Talent', description: 'Mathematical reasoning and calculation.' }
];

export type QuestionType =
  | 'fill_blank'
  | 'matching'
  | 'multiple_choice'
  | 'single_choice'
  | 'figure_selection'
  | 'audio_listening'
  | 'jigsaw';

export const QUESTION_TYPES: ReadonlyArray<{ type: QuestionType; label: string; short: string }> = [
  { type: 'fill_blank', label: 'Fill in Blank', short: 'FB' },
  { type: 'matching', label: 'Matching', short: 'MT' },
  { type: 'multiple_choice', label: 'Multiple Choice', short: 'MC' },
  { type: 'single_choice', label: 'Single Choice', short: 'SC' },
  { type: 'figure_selection', label: 'Figure Selection', short: 'FG' },
  { type: 'audio_listening', label: 'Audio Listening', short: 'AU' },
  { type: 'jigsaw', label: 'Jigsaw Puzzle', short: 'JP' }
];

export function questionTypeLabel(type: QuestionType): string {
  const found = QUESTION_TYPES.find((t) => t.type === type);
  return found ? found.label : type;
}

export type Difficulty = 'easy' | 'medium' | 'hard';
export const DIFFICULTY_LABELS: Record<Difficulty, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

/**
 * all_or_nothing: full weight only for a fully correct answer.
 * partial: weight is scaled by the fraction answered correctly (see shared/scoring.ts).
 */
export type ScoringMode = 'all_or_nothing' | 'partial';

export interface ChoiceOption {
  id: string;
  text: string;
  imageAssetId: string | null;
}

export interface SingleChoiceSpec {
  type: 'single_choice';
  options: ChoiceOption[];
  correctOptionId: string | null;
  shuffle: boolean;
}

export interface MultipleChoiceSpec {
  type: 'multiple_choice';
  options: ChoiceOption[];
  correctOptionIds: string[];
  shuffle: boolean;
}

/** A blank is written in the template as [[blankId]]. */
export interface BlankDefinition {
  id: string;
  acceptedAnswers: string[];
  caseSensitive: boolean;
}

export interface FillBlankSpec {
  type: 'fill_blank';
  template: string;
  blanks: BlankDefinition[];
}

/** Each pair's left item matches its own right item; the right column is shuffled for students. */
export interface MatchingPair {
  id: string;
  left: string;
  right: string;
}

export interface MatchingSpec {
  type: 'matching';
  pairs: MatchingPair[];
  /** Extra right-hand items that match nothing. */
  distractors: string[];
}

/** Rectangle in coordinates relative to the image (0..1). */
export interface FigureRegion {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  correct: boolean;
}

export interface FigureSelectionSpec {
  type: 'figure_selection';
  imageAssetId: string | null;
  regions: FigureRegion[];
}

export type AudioAnswerMode = 'single_choice' | 'multiple_choice' | 'text';

export interface AudioListeningSpec {
  type: 'audio_listening';
  audioAssetId: string | null;
  /** 0 = unlimited. */
  maxPlays: number;
  answerMode: AudioAnswerMode;
  options: ChoiceOption[];
  correctOptionIds: string[];
  acceptedAnswers: string[];
  caseSensitive: boolean;
}

export interface JigsawSpec {
  type: 'jigsaw';
  imageAssetId: string | null;
  rows: number;
  cols: number;
  /** 0 = no time limit. */
  timeLimitSeconds: number;
}

export type QuestionSpec =
  | FillBlankSpec
  | MatchingSpec
  | MultipleChoiceSpec
  | SingleChoiceSpec
  | FigureSelectionSpec
  | AudioListeningSpec
  | JigsawSpec;

export interface Question {
  id: string;
  sectionId: string;
  type: QuestionType;
  title: string;
  description: string;
  /** Question content (stem); may include code blocks, formulas and images. */
  content: RichDoc;
  /** Score weight (SRS 4.2), > 0. */
  weight: number;
  categoryId: string | null;
  difficulty: Difficulty;
  scoringMode: ScoringMode;
  /** Curriculum sections this question assesses; always includes its own section. */
  relatedSectionIds: string[];
  tags: string[];
  spec: QuestionSpec;
  position: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export function defaultQuestionSpec(type: QuestionType, makeId: () => string): QuestionSpec {
  const option = (text: string): ChoiceOption => ({ id: makeId(), text, imageAssetId: null });
  switch (type) {
    case 'single_choice': {
      const options = [option('Option A'), option('Option B'), option('Option C'), option('Option D')];
      return { type, options, correctOptionId: options[0].id, shuffle: false };
    }
    case 'multiple_choice': {
      const options = [option('Option A'), option('Option B'), option('Option C'), option('Option D')];
      return { type, options, correctOptionIds: [options[0].id], shuffle: false };
    }
    case 'fill_blank':
      return {
        type,
        template: 'The capital of France is [[1]].',
        blanks: [{ id: '1', acceptedAnswers: ['Paris'], caseSensitive: false }]
      };
    case 'matching':
      return {
        type,
        pairs: [
          { id: makeId(), left: 'Item 1', right: 'Match 1' },
          { id: makeId(), left: 'Item 2', right: 'Match 2' }
        ],
        distractors: []
      };
    case 'figure_selection':
      return { type, imageAssetId: null, regions: [] };
    case 'audio_listening': {
      const options = [option('Option A'), option('Option B')];
      return {
        type,
        audioAssetId: null,
        maxPlays: 0,
        answerMode: 'single_choice',
        options,
        correctOptionIds: [options[0].id],
        acceptedAnswers: [],
        caseSensitive: false
      };
    }
    case 'jigsaw':
      return { type, imageAssetId: null, rows: 3, cols: 3, timeLimitSeconds: 0 };
  }
}

/* ------------------------------------------------------------------ */
/* Assessments (examinations built from questions)                       */
/* ------------------------------------------------------------------ */

export type AssessmentType = 'quiz' | 'unit_test' | 'midterm' | 'final' | 'summative' | 'talent';

export const ASSESSMENT_TYPE_LABELS: Record<AssessmentType, string> = {
  quiz: 'Quiz',
  unit_test: 'Unit Test',
  midterm: 'Midterm Exam',
  final: 'Final Exam',
  summative: 'Summative Exam',
  talent: 'Talent Assessment'
};

/**
 * weight:        score = earned / max weight, scaled to totalScore.
 * category:      score = sum over enabled categories of (category percent x category weight %).
 * comprehensive: average of the two.
 */
export type ScoringMethod = 'weight' | 'category' | 'comprehensive';

export interface CategoryWeight {
  categoryId: string;
  enabled: boolean;
  /** Percent, enabled weights should sum to 100. */
  weight: number;
}

export interface Assessment {
  id: string;
  courseId: string;
  title: string;
  type: AssessmentType;
  durationMinutes: number;
  totalScore: number;
  passingScore: number;
  status: 'draft' | 'published';
  scoringMethod: ScoringMethod;
  categoryWeights: CategoryWeight[];
  questionIds: string[];
  shuffleQuestions: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Packages and licenses                                                 */
/* ------------------------------------------------------------------ */

export type AuthorizationMode = 'qr_offline' | 'license_server';

export interface PackageCounts {
  chapters: number;
  sections: number;
  materials: number;
  questions: number;
  assessments: number;
  assets: number;
}

export interface PackageRecord {
  id: string;
  courseId: string;
  courseTitle: string;
  versionLabel: string;
  filePath: string;
  fileName: string;
  size: number;
  sha256: string;
  keyId: string;
  authMode: AuthorizationMode;
  status: 'draft' | 'published';
  counts: PackageCounts;
  verified: boolean;
  builtAt: Timestamp;
  builtBy: string;
}

export type LicenseType = 'machine_bound' | 'floating';
export type LicenseStatus = 'unbound' | 'inactive' | 'activated' | 'revoked';

export const LICENSE_STATUS_LABELS: Record<LicenseStatus, string> = {
  unbound: 'Unbound',
  inactive: 'Inactive',
  activated: 'Activated',
  revoked: 'Revoked'
};

export interface License {
  id: string;
  licenseNumber: string;
  courseId: string;
  courseTitle: string;
  packageId: string;
  packageVersion: string;
  licenseType: LicenseType;
  /** Privacy-conscious machine identifier reported by the Learning Browser (e.g. HW-9C4A2E7B1D8F). */
  bindId: string | null;
  status: LicenseStatus;
  validUntil: Timestamp | null;
  buyerName: string;
  buyerContact: string;
  price: number;
  currency: string;
  notes: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  activatedAt: Timestamp | null;
  revokedAt: Timestamp | null;
}

/* ------------------------------------------------------------------ */
/* Examination results imported from Learning Browsers                   */
/* ------------------------------------------------------------------ */

export interface CategoryScore {
  categoryName: string;
  percent: number;
}

export interface ExamResultRecord {
  id: string;
  studentId: string;
  studentName: string;
  courseId: string;
  courseTitle: string;
  assessmentId: string;
  assessmentTitle: string;
  score: number;
  totalScore: number;
  percent: number;
  passed: boolean;
  categoryScores: CategoryScore[];
  /** questionId -> fraction correct (0..1), for exam analysis. */
  questionFractions: Record<string, number>;
  takenAt: Timestamp;
  importedAt: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Tree view                                                           */
/* ------------------------------------------------------------------ */

export interface MaterialSummary {
  id: string;
  kind: MaterialKind;
  title: string;
}

export interface QuestionSummary {
  id: string;
  type: QuestionType;
  title: string;
}

export interface SectionNode {
  id: string;
  title: string;
  materials: MaterialSummary[];
  questionCount: number;
}

export interface ChapterNode {
  id: string;
  title: string;
  sections: SectionNode[];
}

export interface CourseNode {
  id: string;
  title: string;
  status: CourseStatus;
  chapters: ChapterNode[];
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export type CompressionLevel = 'none' | 'normal' | 'maximum';

export interface AppSettings {
  systemName: string;
  organization: string;
  autoSaveEnabled: boolean;
  autoSaveMinutes: number;
  restoreLastSession: boolean;
  verifyAfterBuild: boolean;
  compression: CompressionLevel;
  defaultAuthMode: AuthorizationMode;
  licensePrefix: string;
  defaultValidityDays: number;
  qrErrorCorrection: 'L' | 'M' | 'Q' | 'H';
  showWelcome: boolean;
  theme: 'light' | 'dark';
  uiScale: number;
  contentLanguage: string;
  /** Language of the editor's own screens: English or Simplified Chinese. */
  uiLanguage: 'en' | 'zh-CN';
  storageQuotaGb: number;
  pythonPath: string;
  javaHome: string;
  codeTimeoutSeconds: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  systemName: 'Self-Learning Support Program',
  organization: 'Education Center',
  autoSaveEnabled: true,
  autoSaveMinutes: 5,
  restoreLastSession: true,
  verifyAfterBuild: true,
  compression: 'normal',
  defaultAuthMode: 'qr_offline',
  licensePrefix: 'CP',
  defaultValidityDays: 0,
  qrErrorCorrection: 'M',
  showWelcome: true,
  theme: 'light',
  uiScale: 100,
  contentLanguage: 'en',
  uiLanguage: 'en',
  storageQuotaGb: 10,
  pythonPath: '',
  javaHome: '',
  codeTimeoutSeconds: 10
};

/** Machine-level preferences kept in a JSON file (needed before the database opens). */
export interface StoragePaths {
  projects: string;
  media: string;
  packages: string;
  backup: string;
}

export interface Preferences {
  hardwareAcceleration: boolean;
  paths: StoragePaths;
  lastSession: { page: string; courseId: string | null; sectionId: string | null } | null;
}

/* ------------------------------------------------------------------ */
/* Code execution                                                      */
/* ------------------------------------------------------------------ */

export interface CodeRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
}
