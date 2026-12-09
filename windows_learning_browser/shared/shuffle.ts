/**
 * Deterministic orderings shared by the main process and the renderer, so
 * both sides agree on the display order of matching items without sending
 * the answer key to the page.
 */
import { Question } from './domain';

export function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    const j = Math.abs(h) % (i + 1);
    const t = out[i];
    out[i] = out[j];
    out[j] = t;
  }
  return out;
}

/** Right-hand matching items in display order with the key the scorer expects. */
export function matchingItems(q: Question): Array<{ key: string; text: string }> {
  if (q.spec.type !== 'matching') return [];
  const items = q.spec.pairs.map((p) => ({ key: p.id, text: p.right })).concat(q.spec.distractors.map((d, i) => ({ key: 'distractor:' + i, text: d })));
  return seededShuffle(items, q.id + '|m');
}

/** Initial jigsaw placement: shuffled, never already solved. */
export function initialJigsaw(questionId: string, pieces: number): number[] {
  const order = seededShuffle(Array.from({ length: pieces }, (_, i) => i), questionId + '|j');
  if (pieces > 1 && order.every((v, i) => v === i)) order.reverse();
  return order;
}
