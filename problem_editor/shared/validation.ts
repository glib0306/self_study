/**
 * Validation rules shared by the editor UI (inline warnings), the main process
 * (input validation before writing to SQLite) and the .pau exporter (a course
 * with invalid questions cannot be exported).
 */
import { Question, QuestionSpec } from './domain';

export const LIMITS = {
  titleMax: 200,
  descriptionMax: 5000,
  optionTextMax: 1000,
  maxOptions: 20,
  maxBlanks: 50,
  maxPairs: 50,
  maxRegions: 50,
  maxWeight: 1000,
  jigsawMin: 2,
  jigsawMax: 10,
  codeMaxBytes: 1024 * 1024,
  docMaxBytes: 8 * 1024 * 1024
};

const BLANK_PATTERN = /\[\[([A-Za-z0-9_-]{1,32})\]\]/g;

/** Blank ids that appear in a fill-in-the-blank template, in order. */
export function blankIdsInTemplate(template: string): string[] {
  const ids: string[] = [];
  let match: RegExpExecArray | null;
  BLANK_PATTERN.lastIndex = 0;
  while ((match = BLANK_PATTERN.exec(template)) !== null) ids.push(match[1]);
  return ids;
}

function unique(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

export function validateQuestionSpec(spec: QuestionSpec): string[] {
  const errors: string[] = [];
  switch (spec.type) {
    case 'single_choice':
      if (spec.options.length < 2) errors.push('At least two options are required.');
      if (spec.options.length > LIMITS.maxOptions) errors.push('Too many options.');
      if (!spec.correctOptionId || !spec.options.some((o) => o.id === spec.correctOptionId))
        errors.push('Select the correct option.');
      if (spec.options.some((o) => o.text.trim() === '' && !o.imageAssetId)) errors.push('Every option needs text or an image.');
      break;
    case 'multiple_choice':
      if (spec.options.length < 2) errors.push('At least two options are required.');
      if (spec.options.length > LIMITS.maxOptions) errors.push('Too many options.');
      if (spec.correctOptionIds.length === 0) errors.push('Select at least one correct option.');
      if (spec.correctOptionIds.some((id) => !spec.options.some((o) => o.id === id)))
        errors.push('A correct answer refers to a removed option.');
      if (spec.options.some((o) => o.text.trim() === '' && !o.imageAssetId)) errors.push('Every option needs text or an image.');
      break;
    case 'fill_blank': {
      const inTemplate = blankIdsInTemplate(spec.template);
      if (inTemplate.length === 0) errors.push('The text needs at least one blank, written as [[1]].');
      if (!unique(inTemplate)) errors.push('Each blank may appear only once in the text.');
      if (spec.blanks.length > LIMITS.maxBlanks) errors.push('Too many blanks.');
      inTemplate.forEach((id) => {
        const blank = spec.blanks.find((b) => b.id === id);
        if (!blank) errors.push('Blank [[' + id + ']] has no accepted answers.');
        else if (blank.acceptedAnswers.filter((a) => a.trim() !== '').length === 0)
          errors.push('Blank [[' + id + ']] needs at least one accepted answer.');
      });
      break;
    }
    case 'matching':
      if (spec.pairs.length < 2) errors.push('At least two pairs are required.');
      if (spec.pairs.length > LIMITS.maxPairs) errors.push('Too many pairs.');
      if (spec.pairs.some((p) => p.left.trim() === '' || p.right.trim() === '')) errors.push('Every pair needs both sides.');
      break;
    case 'figure_selection':
      if (!spec.imageAssetId) errors.push('Choose a figure image.');
      if (spec.regions.length === 0) errors.push('Draw at least one region on the figure.');
      if (spec.regions.length > LIMITS.maxRegions) errors.push('Too many regions.');
      if (!spec.regions.some((r) => r.correct)) errors.push('Mark at least one region as correct.');
      if (spec.regions.some((r) => r.width <= 0 || r.height <= 0 || r.x < 0 || r.y < 0 || r.x + r.width > 1.0001 || r.y + r.height > 1.0001))
        errors.push('A region lies outside the figure.');
      break;
    case 'audio_listening':
      if (!spec.audioAssetId) errors.push('Choose an audio file.');
      if (spec.maxPlays < 0) errors.push('Maximum plays cannot be negative.');
      if (spec.answerMode === 'text') {
        if (spec.acceptedAnswers.filter((a) => a.trim() !== '').length === 0) errors.push('Add at least one accepted answer.');
      } else {
        if (spec.options.length < 2) errors.push('At least two options are required.');
        if (spec.correctOptionIds.length === 0) errors.push('Select the correct option.');
        if (spec.answerMode === 'single_choice' && spec.correctOptionIds.length > 1)
          errors.push('Single-choice mode allows only one correct option.');
        if (spec.correctOptionIds.some((id) => !spec.options.some((o) => o.id === id)))
          errors.push('A correct answer refers to a removed option.');
      }
      break;
    case 'jigsaw':
      if (!spec.imageAssetId) errors.push('Choose a puzzle image.');
      if (
        spec.rows < LIMITS.jigsawMin ||
        spec.rows > LIMITS.jigsawMax ||
        spec.cols < LIMITS.jigsawMin ||
        spec.cols > LIMITS.jigsawMax
      )
        errors.push('Rows and columns must be between ' + LIMITS.jigsawMin + ' and ' + LIMITS.jigsawMax + '.');
      if (spec.timeLimitSeconds < 0) errors.push('Time limit cannot be negative.');
      break;
  }
  return errors;
}

export function validateQuestion(q: Question): string[] {
  const errors: string[] = [];
  if (q.title.trim() === '') errors.push('Title is required.');
  if (q.title.length > LIMITS.titleMax) errors.push('Title is too long.');
  if (!(q.weight > 0) || q.weight > LIMITS.maxWeight) errors.push('Score weight must be greater than 0 and at most ' + LIMITS.maxWeight + '.');
  if (q.type !== q.spec.type) errors.push('Question type does not match its configuration.');
  return errors.concat(validateQuestionSpec(q.spec));
}
