// GOAL-NAMES-FILES (12-22: 271 build goals waited and 7 named a file, so the rule «a subagent only takes work that names its files and its
// test» sent every one to a heavier body). The goal's words rank the files on main, the authoring brain picks from that list, and only a
// name that is on main is written. Observation: `goal-names` event. Recovery: nothing picked = the goal says so and is not asked again.
import { dirname, join } from 'node:path/posix';
import type { Candidate } from './index.js';

export interface NamesPolicy { readonly candidatesMax: number; readonly filesMax: number; readonly testsMax: number; readonly instruction: string }
export interface GoalNames { readonly at: string; readonly files: readonly string[]; readonly tests: readonly string[]; readonly read: number }
export interface MainText {
  /** Source files of main: no test, no simulation world. */
  readonly files: readonly string[];
  /** How often each asked word stands in each file. */
  readonly count: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** The `*.test.*` and `*.spec.*` files on main that import the file by a relative path, the one beside it first. A test that reaches it
   *  another way (a package name, a spawned command) is not seen, and the goal's text says so. */
  tests(file: string): readonly string[];
}
type Git = (args: readonly string[], input?: string) => Buffer | null;
/** What a git run answers. A search that ends with 1 found nothing, and that is an answer; null = git could not do it. */
export const gitAnswer = (args: readonly string[], r: { readonly status: number | null; readonly stdout: Buffer }): Buffer | null => r.status === 0 || (args[0] === 'grep' && r.status === 1) ? r.stdout : null;

const STOP = new Set('the and for with from that this into must when not only are fix one all per src test tests graph graphs yaml live real proof goal cell done main error fail failure new add its has have'.split(' '));
export const wordsOf = (text: string): string[] => (text.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g) ?? []).map(w => w.toLowerCase());
type Named = Pick<Candidate, 'id' | 'title' | 'done' | 'contract'> & { readonly goal?: string };
const textOf = (c: Named): string => [c.id.toLowerCase(), c.title, c.done, ...(c.contract?.core.map(r => r.claim) ?? []), /^Task: .+$/m.exec(c.goal ?? '')?.[0].slice(6) ?? ''].join(' ');
export const nameWords = (c: Named): Set<string> => new Set(wordsOf(textOf(c)).filter(w => w.length > 2 && !STOP.has(w)));

const isTest = (path: string): boolean => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
const TESTS = ['test', 'spec'].flatMap(k => ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map(x => `*.${k}.${x}`));
const LOOKED = ['src', 'graphs', 'scripts', 'apps'], ENDS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const SOURCE = /\.(?:[cm]?[jt]sx?|py|sh|ya?ml|swift|cs|ps1)$/, OUTSIDE = /^(?:src\/(?:ux-sim|dashboard)|graphs\/evidence)\//;

/** One read of main at `ref` for all goals of a tick. null = it could not be read. */
export function readMainText(git: Git, ref: string, wanted: ReadonlySet<string>): MainText | null {
  const listed = git(['ls-tree', '-r', '--name-only', ref, ...LOOKED])?.toString().split('\n').filter(f => SOURCE.test(f));
  const imports = git(['grep', '-I', '-E', `['"\`]\\.\\.?/`, ref, '--', ...TESTS])?.toString().split('\n');
  if (!listed?.length || !imports) return null;
  const files = listed.filter(f => !isTest(f) && !OUTSIDE.test(f));
  const blobs = git(['cat-file', '--batch'], files.map(f => `${ref}:${f}\n`).join(''));
  if (!blobs) return null;
  const count = new Map<string, Map<string, number>>([...wanted].map(w => [w, new Map()]));
  let at = 0;
  for (const file of files) {
    const end = blobs.indexOf(10, at), size = Number(blobs.toString('latin1', at, end).split(' ')[2]);
    if (!Number.isInteger(size)) return null;
    for (const w of wordsOf(blobs.toString('latin1', end + 1, end + 1 + size))) { const m = count.get(w); if (m) m.set(file, (m.get(file) ?? 0) + 1); }
    at = end + size + 2;
  }
  const known = new Set(files), importers = new Map<string, string[]>();
  for (const row of imports) {
    const [, test = '', text = ''] = /^[^:]+:([^:]+):(.*)$/.exec(row) ?? [];
    for (const [, said] of text.matchAll(/['"`](\.\.?\/[^'"`]+)['"`]/g)) {
      const file = resolved(test, said!, known);
      if (file) importers.set(file, [...new Set([...importers.get(file) ?? [], test])]);
    }
  }
  const far = (file: string, test: string): number => test === file.replace(/(\.[^.]+)$/, '.test$1') ? 0 : dirname(test) === dirname(file) ? 1 : test.startsWith('src/ux-sim/') ? 3 : 2;
  // The rows above are lines that hold such a path, in a comment or a string too. Which of them import it, the parser says, when a file is picked.
  const tests = (file: string): string[] => {
    const maybe = [...importers.get(file) ?? []].sort((a, b) => far(file, a) - far(file, b) || a.localeCompare(b));
    return maybe.filter(test => imported(git(['cat-file', 'blob', `${ref}:${test}`])?.toString() ?? '', test).some(said => resolved(test, said, known) === file));
  };
  return { files, count, tests };
}
function resolved(test: string, said: string, known: ReadonlySet<string>): string | undefined {
  const path = join(dirname(test), said), bare = path.replace(/\.[cm]?jsx?$/, '');
  return [path, ...ENDS.map(x => bare + x), ...ENDS.map(x => path + x), ...ENDS.map(x => `${path}/index${x}`)].find(p => known.has(p));
}
/** The paths this text imports, at its top or while it runs. A text that does not parse imports nothing we can prove. */
function imported(text: string, test: string): string[] {
  try { return new Bun.Transpiler({ loader: test.endsWith('x') ? 'tsx' : 'ts' }).scanImports(text).map(i => i.path).filter(p => p.startsWith('.')); } catch { return []; }
}

/** The files whose path and text carry the goal's words, rarer words first. A path the goal already writes leads. */
export function nameCandidates(c: Named, main: MainText, max: number): string[] {
  const text = textOf(c), total = main.files.length, words = [...nameWords(c)], score = new Map<string, number>();
  const paths = main.files.map(f => [f, new Set(wordsOf(f))] as const);
  const add = (f: string, n: number) => score.set(f, (score.get(f) ?? 0) + n);
  for (const w of words) {
    const inPath = paths.filter(([, p]) => p.has(w)), inText = main.count.get(w);
    for (const [f, p] of inPath) add(f, Math.log(total / inPath.length) / (1 + 0.15 * p.size));
    if (inText?.size) for (const [f, n] of inText) add(f, Math.log(1 + total / inText.size) * n / (n + 2) / 2);
  }
  const written = main.files.filter(f => text.includes(f));
  return [...new Set([...written, ...[...score].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([f]) => f)])].slice(0, max);
}

export const namesAsk = (candidates: readonly string[], p: NamesPolicy): string => `\n\n${p.instruction.replace('{{max}}', String(p.filesMax))}\n${candidates.join('\n')}`;

/** Splits the reply into the brief and the picked names. A name that was not offered is no pick, whatever the brain says about it.
 *  `answered` false = there was a list and the reply has no FILES line: the brain did not say «none», so the goal is asked again. */
export function readNames(reply: string, candidates: readonly string[], main: MainText, p: NamesPolicy): { answered: boolean; brief: string; files: string[]; tests: string[] } {
  const lines = reply.split('\n'), said = lines.filter(l => /^\W*FILES\b/.test(l)).join(' ');
  const files = [...new Set(said.match(/[\w@.-]+(?:\/[\w@.-]+)+/g) ?? [])].filter(f => candidates.includes(f)).slice(0, p.filesMax);
  return { answered: !candidates.length || said !== '', brief: lines.filter(l => !/^\W*FILES\b/.test(l)).join('\n'), files, tests: [...new Set(files.flatMap(f => main.tests(f).slice(0, 1)))].slice(0, p.testsMax) };
}

export function namesText(n: Pick<GoalNames, 'files' | 'tests' | 'read'>): string {
  if (!n.read) return 'Files to change: not found (no source file under src, graphs, scripts or apps carries the words of this goal; tests, simulation worlds and other folders were not searched); find them first.';
  if (!n.files.length) return `Files to change: not found (${n.read} files on main were looked at); find them first.`;
  return `Files to change, all on main (picked by a search, so read them before you decide): ${n.files.join(', ')}. ${n.tests.length ? `Tests that name them: ${n.tests.join(', ')}.` : 'Tests: none found. Only relative imports in *.test and *.spec files were searched, so whether a test covers them is not known.'}`;
}
/** Puts the names behind the task of a goal that was written without them. */
export const addNames = (goal: string, text: string): string => goal.replace(/^Task: .+$/m, line => `${line} ${text}`);
