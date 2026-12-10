/**
 * Types shared by the Teacher app's main process and its UI.
 */

/** Face sign-in: samples captured at enrollment and the descriptor size of face-api. */
export const FACE_ENROLL_SAMPLES = 3;
export const FACE_DESCRIPTOR_LENGTH = 128;
/** Euclidean distance under which two face descriptors are the same person (face-api recommends 0.6; stricter here). */
export const FACE_THRESHOLD = 0.5;

export interface TeacherAccount {
  id: string;
  username: string;
  displayName: string;
  hasFace: boolean;
  faceConsentAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface CategoryScore {
  categoryName: string;
  percent: number;
}

/** One record of a "slsp-results" file exported by a Learning Explorer (Windows or Android). */
export interface ExamResultRecord {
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
  /** Question id -> fraction of the points earned (0..1). */
  questionFractions: Record<string, number>;
  /** Optional question id -> title; without it the report shows the question id. */
  questionTitles?: Record<string, string>;
  /** Optional question id -> the correct answer as plain text. */
  questionAnswers?: Record<string, string>;
  takenAt: string;
}

export interface ReportFilter {
  courseId?: string | null;
  assessmentId?: string | null;
  /** 0 = all time. */
  periodDays?: number;
}

export interface Trend {
  value: number;
  /** Change versus the previous period of equal length, null when not comparable. */
  delta: number | null;
}

export interface ReportData {
  students: Trend;
  examsTaken: Trend;
  averageScore: Trend;
  passRate: Trend;
  highest: number;
  lowest: number;
  distribution: Array<{ label: string; count: number }>;
  categories: Array<{ name: string; average: number; share: number }>;
  strongAreas: string[];
  weakAreas: string[];
  usage: Array<{ date: string; count: number }>;
  topCourses: Array<{ title: string; average: number; passRate: number; exams: number }>;
  studentRows: Array<{ studentId: string; name: string; exams: number; average: number; best: number; passRate: number; last: string }>;
  examAnalysis: Array<{ assessmentTitle: string; attempts: number; average: number; passRate: number; hardestQuestion: string }>;
  questionAnalysis: Array<{ questionId: string; title: string; answer: string; assessment: string; attempts: number; correct: number; correctRate: number }>;
  hasData: boolean;
}

export interface Option {
  id: string;
  title: string;
}
