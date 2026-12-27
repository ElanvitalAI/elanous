// CLASH-WORD-MERGE. S: git calls two changes a clash when they touch the same line. C: often each side changed other words of it: of 217 conflict
// blocks read on 12-25, 74 were such, and each went to a brain. Q: must a brain read what no word disputes? A: no. The words of the block are merged
// three ways, as git merges lines. It is taken only when a word that nobody changed stands between two changes; anything else stays a clash.
// Observation: the receipt names the rule `known:words`. Decision: this file. Recovery: types, the branch's own tests and the second reader see the
// whole file afterwards, and a red one goes to a brain with both sides as before.
import { parseDiff3 } from '../../kit/smart-merge/conflict-ladder.js';

export const WORDS_RULE = 'known:words';
const words = (s: string): string[] => s.match(/\s+|[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu) ?? [];
const COMPARE_MAX = 4_000_000; // not-policy: cells of one comparison, a few hundredths of a second
interface Edit { readonly from: number; readonly to: number; readonly put: string[] }

/** What one side changed of the base, as edits on its words · null = too long to compare. */
function editsOf(base: readonly string[], side: readonly string[]): Edit[] | null {
  let p = 0; while (p < base.length && p < side.length && base[p] === side[p]) p++;
  let s = 0; while (s < base.length - p && s < side.length - p && base[base.length - 1 - s] === side[side.length - 1 - s]) s++;
  const a = base.slice(p, base.length - s), b = side.slice(p, side.length - s), cols = b.length + 1;
  if ((a.length + 1) * cols > COMPARE_MAX) return null;
  const len = new Uint32Array((a.length + 1) * cols);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    len[i * cols + j] = a[i] === b[j] ? 1 + len[(i + 1) * cols + j + 1]! : Math.max(len[(i + 1) * cols + j]!, len[i * cols + j + 1]!);
  const out: Edit[] = []; let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    const from = i, put: string[] = [];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && len[(i + 1) * cols + j]! >= len[i * cols + j + 1]!)) i++; else put.push(b[j++]!);
    }
    out.push({ from: p + from, to: p + i, put });
  }
  return out;
}

/** Both sides' changes of one text, when a word nobody touched stands between every two of them · null = they dispute a word, or one is too long. */
export function mergeWords(base: string, ours: string, theirs: string): string | null {
  const b = words(base), own = editsOf(b, words(ours)), main = editsOf(b, words(theirs));
  if (!own?.length || !main?.length || !base.trim()) return null;
  const apart = (x: Edit, y: Edit): boolean => b.slice(x.to, y.from).some(w => /[\p{L}\p{N}_$]/u.test(w)); // a comma or a bracket is not a word
  const all = [...own, ...main].sort((x, y) => x.from - y.from || x.to - y.to);
  for (const x of own) for (const y of main) {
    const [first, second] = x.from <= y.from ? [x, y] : [y, x];
    if (first.to > second.from || !apart(first, second)) return null;
  }
  const out: string[] = []; let at = 0;
  for (const e of all) { out.push(...b.slice(at, e.from), ...e.put); at = e.to; }
  return [...out, ...b.slice(at)].join('');
}

/** A file with diff3 markers, its undisputed blocks merged. `left` = blocks that are still a clash. */
export function mergeUndisputed(text: string): { text: string; merged: number; left: number } {
  const hunks = parseDiff3(text);
  if (!hunks) return { text, merged: 0, left: 1 };
  const lines = text.split('\n'); let merged = 0;
  for (const h of [...hunks].reverse()) {
    const both = mergeWords(h.base.join('\n'), h.ours.join('\n'), h.theirs.join('\n'));
    if (both === null) continue;
    lines.splice(h.start, h.end - h.start + 1, ...both.split('\n')); merged++;
  }
  return { text: lines.join('\n'), merged, left: hunks.length - merged };
}
