// S: a scene proof holds while the files of the scene stand on main. C (12-30): three lines of a comment and an optional field in sim-world/types.ts, which every scene
// imports, made 112 good proofs old in one hour, and no running code had changed. Q: which change asks for a new run? A: a change of the running code. Both versions go through
// the compiler that runs the scenes; when what is left of them is the same byte for byte, the proof stands and says so. Whatever cannot be compared counts as changed.
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';

/** One file at two commits. `print` = the sha256 that the proof recorded for it. */
export interface Version { readonly commit: string; readonly print?: string }
export interface Pair { readonly file: string; readonly a: Version; readonly b: Version; /** every file of the scene */ readonly scene: readonly string[] }

/** Code of scenes only: packs, expects, fixtures and the product stay byte for byte. */
export const isSceneCode = (file: string): boolean => /^src\/ux-sim\/[\w@./-]+\.tsx?$/u.test(file) && !/\.d\.ts$/u.test(file);
/** A line that a program may read although the compiler drops it. */
const READ_BY_A_PROGRAM = /@[\w-]|not-policy|source:|#\s?\d|\bbun\b|eslint|biome|sourceMappingURL|pragma|\/\/\/\s*</iu;
/** A scene that can see text or types: it starts a type check or a compiler, or names the file itself (added for each question). */
const SEES_TEXT = ['(^|[^A-Za-z])tsc([^A-Za-z]|$)', 'tsgo', 'type-?check', 'createProgram', 'createSourceFile', 'transpile', 'Transpiler'];
/** … or it finds files by a listing or by its own place, and reads files. A listing alone gives names, and those did not change. */
const FINDS = ['readdir', 'Glob\\(', 'ls-files', 'import\\.meta\\.(path|file|url)', '__filename'], READS = ['readFile', 'Bun\\.file', 'createReadStream', 'openSync'];
/** It lists and reads the packs under src/ux-sim/worlds, and no code. */
const PACKS_ONLY = 'src/ux-sim/sim-world/world-registry.ts';
const FULL = /^[0-9a-f]{40}$/u;

export function runningCode(file: string, text: string): string | null {
  const B = (globalThis as { Bun?: { Transpiler: new (o: object) => { transformSync(code: string): string } } }).Bun;
  if (!B?.Transpiler) return null;
  try { return new B.Transpiler({ loader: file.endsWith('x') ? 'tsx' : 'ts', target: 'bun', deadCodeElimination: false, inline: false }).transformSync(text); } catch { return null; }
}
const lines = (text: string): Map<string, number> => { const n = new Map<string, number>(); for (const l of text.split('\n')) { const t = l.trim(); if (t) n.set(t, (n.get(t) ?? 0) + 1); } return n; };
/** Only types and comments differ, and none of the lines that differ is one a program reads. */
export function onlyTypesDiffer(file: string, a: string, b: string): boolean {
  const x = lines(a), y = lines(b);
  for (const [line, n] of [...x, ...y]) if ((x.get(line) ?? 0) !== (y.get(line) ?? 0) && n && READ_BY_A_PROGRAM.test(line)) return false;
  const was = runningCode(file, a);
  return was !== null && was === runningCode(file, b);
}

/** Answers for all pairs of a round from three starts of git, made at the first question: one that reads the versions, two that look for scenes which can see the text.
 *  `pairs` = every pair the round may ask about. A pair that is not among them is changed. */
export function sameRunningCode(git: GitRun, main: string, pairs: () => readonly Pair[]): (p: Omit<Pair, 'scene'> & { readonly scene: readonly string[] }) => boolean {
  const name = (file: string, v: Version): string => `${v.commit}:${file}`, key = (p: Pick<Pair, 'file' | 'a' | 'b'>): string => `${p.file} ${p.a.print ?? p.a.commit} ${p.b.print ?? p.b.commit}`;
  let same: Map<string, boolean> | undefined, sees: ReadonlySet<string> | null = null;
  const look = (): Map<string, boolean> => {
    const out = new Map<string, boolean>(), ask = new Map<string, Pair>();
    for (const p of pairs()) if (isSceneCode(p.file) && FULL.test(p.a.commit) && FULL.test(p.b.commit) && !ask.has(key(p))) ask.set(key(p), p);
    if (!ask.size) return out;
    const want = [...new Set([...ask.values()].flatMap(p => [name(p.file, p.a), name(p.file, p.b)]))];
    const r = git(['cat-file', '--batch', '--buffer'], { env: { GIT_NO_LAZY_FETCH: '1' }, input: want.join('\n') + '\n', encoding: 'latin1' } as Parameters<GitRun>[1]);
    if (r.status !== 0) return out;
    const all = Buffer.from(r.stdout, 'latin1'), held = new Map<string, Buffer>(); let at = 0;
    for (const w of want) {
      const end = all.indexOf(10, at); if (end < 0) return new Map();
      const head = all.toString('latin1', at, end), size = Number(/ blob (\d+)$/u.exec(head)?.[1] ?? NaN); at = end + 1;
      if (Number.isNaN(size)) { if (!head.endsWith(' missing')) return new Map(); continue; }
      held.set(w, all.subarray(at, at + size)); at += size + 1;
    }
    const text = (file: string, v: Version): string | null => { const t = held.get(name(file, v)); return t && (!v.print || createHash('sha256').update(t).digest('hex') === v.print) ? t.toString('utf8') : null; };
    for (const [k, p] of ask) { const a = text(p.file, p.a), b = text(p.file, p.b); out.set(k, a !== null && b !== null && onlyTypesDiffer(p.file, a, b)); }
    const names = [...new Set([...ask].filter(([k]) => out.get(k)).map(([, p]) => basename(p.file)))];
    if (names.length) {
      const seen = new Set<string>(), either = (all: readonly string[]): string => all.map(e => `(${e})`).join('|');
      for (const search of [['-e', either([...SEES_TEXT, ...names.map(n => `${n.replace(/\./gu, '\\.')}['"\`]`)])], ['--all-match', '-e', either(FINDS), '-e', either(READS)]]) {
        const g = git(['grep', '-l', '-E', ...search, main, '--', 'src/ux-sim']); if (g.status !== 0 && g.status !== 1) return new Map();
        for (const f of g.stdout.split('\n')) if (f && !f.endsWith(`:${PACKS_ONLY}`)) seen.add(f.slice(main.length + 1));
      }
      // The file that moved is judged by its running code: its own comment about a type check is no type check.
      // 12-31: one such comment in sim-world/types.ts, which every scene imports, switched this comparison off for all scenes.
      const any = (all: readonly string[]): RegExp => new RegExp(all.join('|'), 'mu'), shows = any([...SEES_TEXT, ...names.map(n => `${n.replace(/[.]/gu, '\\.')}['"\`]`)]), finds = any(FINDS), reads = any(READS);
      for (const [k, p] of ask) if (out.get(k) && seen.has(p.file)) {
        const code = runningCode(p.file, text(p.file, p.b) ?? '');
        if (code !== null && !shows.test(code) && !(finds.test(code) && reads.test(code))) seen.delete(p.file);
      }
      sees = seen;
    }
    return out;
  };
  return p => { same ??= look(); return same.get(key(p)) === true && !!sees && !p.scene.some(f => sees!.has(f.split('#')[0]!)); };
}
