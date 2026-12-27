// CLASH-TESTS-TAKE-MAIN (DIRECTOR 12-25). S: 23 of 34 clashes no brain could solve sat in tests and scenes only: main and the branch had each
// repaired the same line of preparation in their own way, and one line cannot say both. C: refusing them keeps a good change out for a line of
// scaffolding. Q: when may main's line stand there? A: in a test or scene, in the clashing blocks only, when every test and scene the branch
// adds is still there, no check of the branch goes, and its tests and scenes are green on the solved head. The lines that go are written on the
// pull request. Observation: the resolution carries them. Decision: the rules below. Recovery: a refusal names the check; a reader decides.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';

export const MAIN_IN_TEST = 'main-line-in-test';
export const isTestOrScene = (path: string): boolean => /\.[cm]?tsx?$/u.test(path) && /\.(?:test|spec)\.[cm]?tsx?$|^test\/|^src\/ux-sim\/sim-world\//u.test(path);

const CHECK = /\bexpect\b|\bassert\b|\bassert[A-Z.]|\bok:\s*(?:false|[^t\s])|\bfail\w*\(|simWorldFailure|\bthrow\b|\.to[A-Z]\w*\(|\breturn\s+\{\s*ok\b/u;
/** Every test and scene a file declares, by name. */
export function declaredNames(text: string): string[] {
  const tests = [...text.matchAll(/\b(?:test|it|describe)(?:\.\w+)*\s*(?:\([^()]*\)\s*)?\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*)\1/gu)].map(m => m[2]!);
  const scenes = [...text.matchAll(/\bid:\s*(['"`])([A-Za-z0-9][\w-]*)\1/gu)].map(m => m[2]!);
  return [...tests, ...scenes];
}
const bag = (lines: readonly string[]): Map<string, number> => { const m = new Map<string, number>(); for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1); return m; };
const indent = (l: string): number => l.length - l.trimStart().length;

/** The branch's own added lines that `out` no longer has, each with whether it belongs to a check. */
export function goneLines(base: string, own: string, out: string): { line: string; check: boolean }[] {
  const had = bag(base.split('\n').map(l => l.trim())), left = bag(out.split('\n').map(l => l.trim())), rows = own.split('\n'), gone: { line: string; check: boolean }[] = [];
  const seen = new Map<string, number>();
  rows.forEach((raw, i) => {
    const line = raw.trim(); if (!line || !/[\p{L}\p{N}]/u.test(line)) return;
    const n = (seen.get(line) ?? 0) + 1; seen.set(line, n);
    if (n <= (had.get(line) ?? 0) || n <= (left.get(line) ?? 0)) return;
    // the call a line stands in: the lines above it that are less and less indented, up to the statement
    let check = CHECK.test(line), at = indent(raw);
    for (let k = i - 1; k >= 0 && at > 0 && !check; k--) {
      const up = rows[k]!; if (!up.trim() || indent(up) >= at) continue;
      if (!/[([{,]\s*$/u.test(up) || /=>\s*\{\s*$|^\s*(?:test|it|describe)\b/u.test(up)) break;   // a body, not a call
      at = indent(up); check = CHECK.test(up);
    }
    gone.push({ line, check });
  });
  return gone;
}

export type MainInTest = { ok: true; text: string; gone: string[] } | { ok: false; why: string };
/** Main's side in the blocks that clash, everything else of both sides kept. */
export function takeMainInTest(git: GitRun, path: string): MainInTest {
  const stage = (n: 1 | 2 | 3) => git(['show', `:${n}:${path}`]);
  const [base, own, main] = [stage(1), stage(2), stage(3)];
  if (base.status !== 0 || own.status !== 0 || main.status !== 0) return { ok: false, why: 'one side added or deleted the file' };
  const dir = mkdtempSync(join(tmpdir(), 'main-in-test-'));
  let text: string;
  try {
    const files = ([['own', own], ['base', base], ['main', main]] as const).map(([n, r]) => { const f = join(dir, n); writeFileSync(f, r.stdout); return f; });
    const r = git(['merge-file', '-p', '--theirs', ...files]);
    if (r.status !== 0) return { ok: false, why: 'the blocks could not be read' };
    text = r.stdout;
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const names = declaredNames(text), had = new Set(declaredNames(base.stdout)), kept = new Set(names);
  const missing = declaredNames(own.stdout).filter(n => !had.has(n) && !kept.has(n));
  if (missing.length) return { ok: false, why: `a test or scene of the branch would go: ${missing.slice(0, 3).join(', ')}` }; // not-policy: names shown
  if (names.length < Math.max(declaredNames(own.stdout).length, declaredNames(main.stdout).length)) return { ok: false, why: 'fewer tests or scenes than before' };
  const gone = goneLines(base.stdout, own.stdout, text), check = gone.find(g => g.check);
  if (check) return { ok: false, why: `needs a reader, a check of the branch would go: ${check.line}` };
  return { ok: true, text, gone: gone.map(g => g.line) };
}

/** The scenes a set of files declares, as `world/ID`, from the packs that name the file. */
export function scenesOf(git: GitRun, files: readonly string[], read: (path: string) => string, parse: (text: string) => unknown): string[] {
  const out = new Set<string>();
  for (const f of files.filter(x => /^src\/ux-sim\/sim-world\/.*\.ts$/u.test(x) && !/\.test\.ts$/u.test(x))) {
    const packs = git(['grep', '-l', '-F', `module: ${f}`, '--', 'src/ux-sim/worlds']).stdout.split('\n').filter(Boolean);
    for (const p of packs) {
      const doc = parse(read(p)) as { world?: string; scenarios?: { id: string; module?: string }[] };
      for (const s of doc.scenarios ?? []) if (doc.world && s.module === f) out.add(`${doc.world}/${s.id}`);
    }
  }
  return [...out].sort();
}

/** What a merge with main left out of the branch's own tests, for the pull request. */
export function goneComment(rows: readonly { path: string; type?: string; gone?: readonly string[]; covered?: string }[], after: string): string {
  const files = rows.flatMap(r => {
    const lines = (r.gone ?? []).slice(0, 20).map(l => l.replaceAll('`', "'").slice(0, 200)); // not-policy: lines and characters shown
    return [`- \`${r.path}\``, ...lines.map(l => `  - \`${l}\``), ...(r.covered ? [`  - the merged file does their work, by another brain's word: ${r.covered.replaceAll('`', "'").slice(0, 300)}`] : [])]; // not-policy: characters shown
  });
  const solved = rows.every(r => r.type === 'llm');
  if (!solved && rows.some(r => r.type === 'llm')) return [rows.filter(r => r.type !== 'llm'), rows.filter(r => r.type === 'llm')].map(part => goneComment(part, after)).join('\n\n');
  return [`Merged with main as ${after.slice(0, 12)}. ${solved ? 'Both sides had rewritten the same lines, and the merged file says some of them in another way.' : "In tests and scenes both sides had rewritten the same lines, and main's version stands now."}`, // not-policy: short commit id
    solved ? 'These lines are not there word for word (imports, comments and words for people; another brain read each one and found its meaning still there):' : 'These lines of this pull request are gone (preparation only, no check):', ...files, '',
    'Its own tests and scenes were green on this head. If one of these lines matters, put it back in a new commit.'].join('\n');
}
