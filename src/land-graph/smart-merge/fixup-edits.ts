// CLASH-FOLLOW-UP-ON-THE-SERVER (DIRECTOR 12-26). S: a merge is solved on a check server and the branch's own tests or the types are red on the
// solved head: one side still calls what the other changed. C: the one small follow-up edit of the graph was never asked there (its brain door
// is HQ's), so 41 of 161 unsolved heads of a day ended red after a good merge. A brain that is asked to make a test green can also do it by asking
// less of the test. Q: what may a follow-up edit change? A: a few lines of the files it was shown, written as «find this, put that», and in a test
// or scene only an import or a missing `await` (one that is added, never one that is taken out). What a test expects, its name, and whether it runs are never touched: such an edit is refused and
// names the line. Observation: the refusal text in the result. Decision: the rules below, on the text before and after. Recovery: a refused or
// useless edit ends the solve as before (the branch's repair gets the red text); the tests and types run again after every edit that is taken.
import { isTestOrScene } from './main-in-tests.js';

export interface FixEdit { path: string; find: string; replace: string }

/** A file that proves something: a test, a scene, or what a scene is declared to give. */
export const isProof = (path: string): boolean => isTestOrScene(path) || /^src\/ux-sim\/worlds\//u.test(path) || /(?:^|\/)__snapshots__\//u.test(path) || /\.snap$/u.test(path);

const IMPORT = /^(?:import\b|export\b[^=]*\bfrom\b|\}\s*from\s*['"]|(?:const|let|var)\s+[^=]+=\s*(?:await\s+import|require)\()/u;
const plain = (line: string): string => line.replace(/\b(?:await|async)\s+/gu, '').replace(/\s+/gu, ' ').trim();
const waits = (line: string): number => [...line.matchAll(/\b(?:await|async)\b/gu)].length;
const bag = (lines: readonly string[]): Map<string, number> => { const m = new Map<string, number>(); for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1); return m; };

/** The lines only one of two texts has, in their order, blank ones left out. */
export function changedLines(before: string, after: string): { gone: string[]; came: string[] } {
  const rows = (t: string) => t.split('\n').map(l => l.trim()).filter(Boolean);
  const a = rows(before), b = rows(after), inB = bag(b), inA = bag(a);
  const take = (list: string[], other: Map<string, number>) => list.filter(l => { const n = other.get(l) ?? 0; if (n > 0) { other.set(l, n - 1); return false; } return true; });
  return { gone: take(a, inB), came: take(b, inA) };
}

/** Why this change of one file is not a follow-up edit · null = it is one. */
export function fixupFault(path: string, before: string, after: string, maxLines: number): string | null {
  const { gone, came } = changedLines(before, after);
  if (!gone.length && !came.length) return null;
  const n = Math.max(gone.length, came.length);
  if (n > maxLines) return `${path}: ${n} changed lines are more than a follow-up edit may write (${maxLines})`;
  if (!isProof(path)) return null;
  if (!isTestOrScene(path)) return `${path}: what a scene or a snapshot expects is never edited`;
  // a test or scene: every line that went has its own line that came, the same but for an import path or an `await`
  const left = [...came];
  for (const g of gone) {
    // an `await` or `async` may come, never go: `await expect(x).rejects…` without its await is a test that cannot fail
    const at = left.findIndex(c => (IMPORT.test(g) && IMPORT.test(c)) || (plain(c) === plain(g) && waits(c) >= waits(g)));
    if (at < 0) return `${path}: a follow-up edit may not change what a test expects, its name, or whether it runs: «${g.slice(0, 120)}»`; // not-policy: length of a shown line
    left.splice(at, 1);
  }
  const extra = left.find(c => !IMPORT.test(c));
  return extra === undefined ? null : `${path}: a follow-up edit may add no line to a test but an import: «${extra.slice(0, 120)}»`; // not-policy: length of a shown line
}

/** The edits a brain wrote, read from its answer · null = it wrote none that can be read. */
export function readEdits(answer: string): FixEdit[] | null {
  const m = /\{[\s\S]*\}/u.exec(answer); if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { edits?: unknown };
    if (!Array.isArray(j.edits)) return null;
    const out = j.edits.filter((e): e is FixEdit => !!e && typeof e === 'object' && typeof (e as FixEdit).path === 'string' && typeof (e as FixEdit).find === 'string' && typeof (e as FixEdit).replace === 'string');
    return out.length === j.edits.length ? out : null;
  } catch { return null; }
}

/** Each edit put into the text it names. `find` stands exactly once in the file, or nothing is written. */
export function applyEdits(files: Readonly<Record<string, string>>, edits: readonly FixEdit[]): { ok: true; files: Record<string, string> } | { ok: false; why: string } {
  const out: Record<string, string> = {};
  for (const e of edits) {
    const text = out[e.path] ?? files[e.path];
    if (text === undefined) return { ok: false, why: `edit outside the shown files: ${e.path}` };
    if (!e.find) return { ok: false, why: `${e.path}: an edit names no text to find` };
    const at = text.indexOf(e.find);
    if (at < 0 || text.indexOf(e.find, at + 1) >= 0) return { ok: false, why: `${e.path}: the text to find stands ${at < 0 ? 'nowhere' : 'more than once'} in the file` };
    out[e.path] = text.slice(0, at) + e.replace + text.slice(at + e.find.length);
  }
  return Object.keys(out).length ? { ok: true, files: out } : { ok: false, why: 'empty follow-up edit' };
}

export const FIXUP_SYSTEM = [
  'You repair one merge. Two sides were merged and the result fails its tests or its type check: one side still uses what the other side changed.',
  'Make the smallest edit that adapts the code to the other side\'s change (for example: call a function that became async with await, use a renamed name). Keep the behaviour of both sides.',
  'Never change what a test expects, never remove, rename or skip a test: in a test file you may only fix an import or add a missing await. If the only way to green is to change an expectation, write no edit.',
  'Reply with JSON only: {"edits": [{"path": "<file shown>", "find": "<exact text that stands once in that file>", "replace": "<new text>"}]}. No edit possible: {"edits": []}.',
].join('\n');
export const fixupAsk = (q: { pr: number; files: Readonly<Record<string, string>>; error: string; intent: string; near?: Readonly<Record<string, readonly number[]>>; mainChange?: string }): string =>
  [`Pull request #${q.pr}. What is red on the merged result:`, q.error, q.intent ? `What each side wants:\n${q.intent}` : '', q.mainChange ? `What main changed in these files since the branch began (the merged files below already hold it):\n${q.mainChange}` : '', ...Object.entries(q.files).map(([f, t]) => `--- ${f}\n${shownPart(f, t, q.error, q.near?.[f])}`)].filter(Boolean).join('\n\n');

/** The files one file imports by a relative path, without their endings. */
export function importsOf(path: string, text: string): string[] {
  const at0 = path.split('/').slice(0, -1);
  return [...text.matchAll(/\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]|\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]/gu)].map(m => {
    const at = [...at0]; for (const part of (m[1] ?? m[2])!.split('/')) { if (part === '..') at.pop(); else if (part !== '.') at.push(part); }
    return at.join('/').replace(/\.[cm]?[jt]sx?$/u, '');
  });
}

/** The files a follow-up edit is shown, the ones it can mend first: the branch's sources the red text names, the branch's sources a named test
 *  imports (a red test names itself, seldom the file that broke), the named tests, then what the merge itself solved. */
export function shownForFixup(touched: readonly string[], error: string, resolved: readonly string[], read: (path: string) => string | null, max: number): string[] {
  const named = touched.filter(f => error.includes(f)), bare = (p: string) => p.replace(/\.[cm]?[jt]sx?$/u, '');
  // a red text that names no file of the branch (a test's name only): every test the branch touched may be the red one
  const tests = named.some(isProof) ? named.filter(isProof) : touched.filter(isTestOrScene);
  const imported = tests.flatMap(t => importsOf(t, read(t) ?? ''));
  const sources = touched.filter(f => !isProof(f) && imported.includes(bare(f)));
  return [...new Set([...named.filter(f => !isProof(f)), ...sources, ...tests.slice(0, 1), ...resolved])].filter(f => read(f) !== null).slice(0, max);
}

const PART_OVER = 30_000, PART_AROUND = 60, PARTS_MAX = 12; // not-policy: a long file is shown in parts: the lines the red text names, with this many lines around each
/** A file as a follow-up brain sees it. A long one is shown where the red text points (`file(12,3)`, `file:12`) and where the branch changed it, else from its top; the edit is
 *  still put into the whole file, so a text to find that stands twice outside the part is refused there. */
export function shownPart(path: string, text: string, error: string, /** lines of the branch's own change in this file */ own: readonly number[] = []): string {
  if (text.length <= PART_OVER) return text;
  const lines = text.split('\n'), at = [...error.matchAll(/([\w./-]+)[(:](\d+)[,:)]/gu)].filter(m => m[1]!.endsWith(path) || path.endsWith(m[1]!)).map(m => Number(m[2])).concat(own).filter(n => n >= 1 && n <= lines.length);
  if (!at.length) return `${text.slice(0, PART_OVER)}\n… (the file goes on: ${lines.length} lines in all)`;
  const spans: Array<[number, number]> = [];
  for (const n of [...new Set(at)].sort((a, b) => a - b).slice(0, PARTS_MAX)) {
    const from = Math.max(1, n - PART_AROUND), to = Math.min(lines.length, n + PART_AROUND), last = spans.at(-1);
    if (last && from <= last[1] + 1) last[1] = to; else spans.push([from, to]);
  }
  return spans.map(([from, to]) => `… lines ${from} to ${to} of ${lines.length}:\n${lines.slice(from - 1, to).join('\n')}`).join('\n');
}

/** A diff of several files without the files `drop` names: their sections go whole, headers and lines. */
export function diffWithout(diff: string, drop: (path: string) => boolean): string {
  // a section whose file cannot be read from its first line (a quoted name) goes too: not knowing the file is no reason to show it
  return diff.split(/^(?=diff --git )/mu).filter(part => { if (!part.startsWith('diff --git ')) return true; const m = /^diff --git a\/(\S+) b\/(\S+)$/mu.exec(part.split('\n', 1)[0]!); return !!m && !(drop(m[1]!) || drop(m[2]!)); }).join('');
}
