// CLASH-TESTS-TAKE-MAIN: the tests and scenes of one branch on the check server that solved it. What could not run is «no», never «yes»; what
// is red on main itself is main's, not the branch's.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt } from '../../git-fs/smart-run.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { FOCUSED_TEST_MS, focusedTests, lendPackages } from '../../kit/smart-merge/repair-lane.js';
import { scenesOf } from './main-in-tests.js';
import { checkOnceMore } from './type-room.js';

const TESTS_MS = 480_000, SCENE_MS = 240_000, SCENES_MAX = 12; // not-policy: a solve holds one check slot, so its proof has an end
type Ran = { ok: boolean; out: string; interrupted?: boolean };
export const runInterrupted = (r: { status: number | null; signal?: string | null; error?: Error }, out: string): boolean =>
  r.status === null || !!r.signal || (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || /\bETIMEDOUT\b/u.test(out);

/** One scene of the worktree's own source, in a throwaway universe. */
function sceneRun(worktree: string, scene: string, universe: string, env: NodeJS.ProcessEnv): Ran {
  const cli = join(worktree, 'bin/elanous.mjs');
  const r = spawnElanousSync(['sim', 'run', scene], { cwd: worktree, bin: cli, stateDir: universe, env, encoding: 'utf8', timeout: SCENE_MS });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error) : ''}`;
  return { ok: r.status === 0 && !runInterrupted(r, out), interrupted: runInterrupted(r, out), out };
}
/** The names bun gives to what failed. Load and syntax errors need not name a test. */
export const failedNames = (out: string): string[] => [...new Set([...out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/gmu)].map(m => m[1]!))];

/** The test file of each test that failed, by the name bun gives the test. */
export function failedFiles(out: string): Map<string, string> {
  const of = new Map<string, string>(); let file = '';
  for (const l of out.split('\n')) { const f = /^(\S+\.(?:test|spec)\.\w+):$/u.exec(l), n = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/u.exec(l); if (f) file = f[1]!; else if (n && file && !of.has(n[1]!)) of.set(n[1]!, file); }
  return of;
}
/** File and full name together identify a test, even when names repeat in other files. */
function failuresByFile(out: string): Array<{ file: string; name: string }> {
  const found: Array<{ file: string; name: string }> = []; let file = '';
  for (const line of out.split('\n')) {
    const f = /^(\S+\.(?:test|spec)\.\w+):$/u.exec(line), n = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/u.exec(line);
    if (f) file = f[1]!;
    else if (n) found.push({ file, name: n[1]! });
  }
  return found;
}
/** What bun wrote about each test that failed: the lines above its «(fail)» line, back to the test before it. The end of a run is its
 *  count of tests, which tells a brain nothing (12-25: the last 600 characters were all a second try heard). */
export function failureText(out: string, names: readonly string[], max = 900): string { // not-policy: length of a failure text
  const lines = out.split('\n'), parts: string[] = [];
  for (const name of names.slice(0, 3)) { // not-policy: three tests are enough to see what broke
    const at = lines.findIndex(l => l.startsWith(`(fail) ${name}`)); if (at < 0) continue;
    let from = at; while (from > 0 && !/^\((?:pass|fail|skip|todo)\) |^\S+\.test\.\w+:$/u.test(lines[from - 1]!)) from--;
    parts.push(lines.slice(from, at + 1).join('\n').slice(-max));
  }
  return parts.join('\n') || out.slice(-600); // not-policy: length of a failure text
}

/** CLASH-OWN-TESTS-SAME-REASON-FU: a failure without what changes from run to run: the run's own folders, times, measured fractions, process numbers and
 *  hashes. A file's name and a small count stay: another file that is missing, or 7 where main has 5, is another reason. */
const settled = (text: string, roots: readonly string[]): string => roots.reduce((t, root) => placeless(t, root), text)
  .replace(/(?:\/private)?\/(?:tmp|var\/folders\/[^/\s]+\/[^/\s]+\/T)\/[\w.@-]+/gu, '<tmp>').replace(/(<tmp>[\w.@/-]*?[-_.])[A-Za-z0-9]{6}(?=[/\s'"`:,)]|$)/gu, '$1#')
  .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|min|seconds?|minutes?)\b|\b\d+\.\d+\b|\b\d{5,}\b|\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gu, '#').trim();
/** Why a scene is red. '' = the run says no reason. */
export function sceneReason(out: string, id: string, roots: readonly string[] = []): string {
  const line = out.split('\n').find(l => l.startsWith(`FAIL ${id} `)) ?? '';
  return settled(line.slice(line.indexOf(' · ') + 1 || line.length), roots);
}
/** Why a test is red: what was thrown and what was compared, not the code around it, whose lines move. '' = the run says no reason. */
export function testReason(out: string, name: string, roots: readonly string[] = []): string {
  if (!out.split('\n').some(l => l.startsWith(`(fail) ${name}`))) return '';
  const said = failureText(out, [name], Infinity).split('\n').filter(l => !/^\s*(?:\d+ \||\^|at )|^\(fail\) |^\S+\.(?:test|spec)\.\w+:$/u.test(l));
  return settled(said.map(l => l.trim()).filter(Boolean).join('\n'), roots);
}

/** The words of a run without the folder it ran in: the name given and the one it really has. */
function placeless(out: string, tree: string): string {
  if (!tree) return out;
  let real = tree; try { real = realpathSync(tree); } catch { /* gone already: the given name is all there is */ }
  return [real, tree].sort((a, b) => b.length - a.length).reduce((text, at) => text.replaceAll(`${at}/`, ''), out);
}
/** The type errors of one tree, counted by file and message. Line numbers move, the checker writes a union in another order each time, and some
 *  messages name the folder of the tree (12-25: main's own TS4058 stood as a new error of every solved head). */
export function typeErrorsOf(out: string, tree = ''): Map<string, number> {
  const seen = new Map<string, number>();
  for (const m of placeless(out, tree).matchAll(/^(\S+?)\(\d+,\d+\): error (TS\d+): (.*)$/gmu)) {
    const key = `${m[1]} ${m[2]} ${m[3]!.split(/[^\w$.]+/u).sort().join(' ')}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  // An error of the whole program names no line, and it can end the check before the rest is read (12-26, #56013: TS1149, two files whose names
  // differ only in case, stood beside one error of main and was not counted).
  for (const m of placeless(out, tree).matchAll(/^error (TS\d+): (.*)$/gmu)) seen.set(`${m[1]} ${m[2]}`, (seen.get(`${m[1]} ${m[2]}`) ?? 0) + 1);
  return seen;
}
export const TYPE_CHECKER = 'node_modules/@typescript/native-preview/bin/tsgo', TYPES_MS = 600_000; // not-policy: a solve holds one check slot, so its proof has an end

/** CLASH-TYPES-BEFORE-PUSH. A call that main added and that misses the branch's new argument is a valid merge and a green test (12-25, #45502).
 *  New errors of the solved tree against main are the solution's. A check that did not run is «no», never «yes». */
export function typesOnThisHost(repo: string, scratch: string, run: (cwd: string) => { status: number | null; out: string } = cwd => {
  const r = checkOnceMore(() => spawnSync(process.execPath, [TYPE_CHECKER, '-p', 'tsconfig.gate.json', '--noEmit'], { cwd, encoding: 'utf8', timeout: TYPES_MS, maxBuffer: 64 * 1024 * 1024 })); // not-policy: 64 MiB of checker output
  return { status: r.error || r.signal ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}) {
  return (o: { worktree: string; main: string }): { ok: boolean; why: string; unmeasured?: true } => {
    const tree = join(scratch, 'main-types'), backs = [lendPackages(repo, o.worktree)];
    let ended = '';
    const errors = (cwd: string): Map<string, number> | null => { const r = run(cwd), found = typeErrorsOf(r.out, cwd); if (r.status === 0 || (r.status !== null && found.size)) return found; ended = `${r.status === null ? 'it had no end' : `exit ${r.status}`}: ${r.out.trim().split('\n').at(-1)!.slice(0, 200)}`; return null; }; // not-policy: length of a reason
    try {
      const mine = errors(o.worktree);
      if (!mine) return { ok: false, unmeasured: true, why: `the type check did not run on this server (${ended})` };
      if (!mine.size) return { ok: true, why: 'no type error' };
      if (gitAt(repo)(['worktree', 'add', '-q', '--detach', tree, o.main]).status !== 0) return { ok: false, unmeasured: true, why: 'main could not be laid out for its type check' };
      backs.push(() => { gitAt(repo)(['worktree', 'remove', '--force', tree]); }, lendPackages(repo, tree));
      const theirs = errors(tree);
      if (!theirs) return { ok: false, unmeasured: true, why: `main could not be type checked on this server (${ended})` };
      const fresh = [...mine].filter(([k, n]) => n > (theirs.get(k) ?? 0)).map(([k]) => k);
      return fresh.length ? { ok: false, why: `${fresh.length} new type error(s): ${fresh.slice(0, 5).join(' · ').slice(0, 900)}` } : { ok: true, why: `no new type error (${mine.size} are main's)` }; // not-policy: length of a failure text
    } finally { for (const back of backs.reverse()) back(); }
  };
}

// the solver's own state and its road to the brains are not the tests' business
export const testEnv = (): NodeJS.ProcessEnv => {
  const nodeEnv = process.env.NODE_ENV;
  const NODE_ENV = nodeEnv === 'development' || nodeEnv === 'production' || nodeEnv === 'test' ? nodeEnv : 'test';
  return { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ELANOUS_(?:STATE_DIR|CONFIG_DIR|BRAIN_RELAY)/u.test(k))), NODE_ENV };
};
const testRunIn = (env: NodeJS.ProcessEnv) => (cwd: string, files: readonly string[]): Ran => {
  const r = spawnSync(process.execPath, ['test', `--timeout=${FOCUSED_TEST_MS}`, ...files], { cwd, env, encoding: 'utf8', timeout: TESTS_MS, maxBuffer: 64 * 1024 * 1024 }); // not-policy: 64 MiB of test output
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error) : ''}`;
  return { ok: r.status === 0 && !runInterrupted(r, out), interrupted: runInterrupted(r, out), out };
};

/** CLASH-BRANCH-RED-IS-NOT-A-CLASH. S: a solved clash is refused when the branch's own tests are red on it. C: of six such heads of 12-25 two were
 *  red at the branch's own head, before any merge: three brains were asked and the answer could never be taken. Q: whose red is it? A: the
 *  branch's tests run at its own head first. A test red there and green on main is the branch's: no brain is asked, and the red text goes to the
 *  branch's repair. Observation: the names and the text in the refusal. Decision: red at the head and not on main. Recovery: a run that had no
 *  end, a red that main has too, or a red in a test file main rewrote since the branch began, says nothing, and the merge goes on as before. null = nothing of the branch is red by itself. */
export function testsBeforeMerge(repo: string, scratch: string, run: (cwd: string, files: readonly string[]) => Ran = testRunIn(testEnv())) {
  return (o: { head: string; files: readonly string[]; main: string }): { red: string[]; text: string } | null => {
    const backs: Array<() => void> = [];
    const tree = (name: string, at: string): string | null => {
      const dir = join(scratch, name);
      if (gitAt(repo)(['worktree', 'add', '-q', '--detach', dir, at]).status !== 0) return null;
      backs.push(() => { gitAt(repo)(['worktree', 'remove', '--force', dir]); }, lendPackages(repo, dir));
      return dir;
    };
    try {
      const own = tree('head-tree', o.head);
      const tests = own ? focusedTests(own, o.files) : [];
      if (!own || !tests.length) return null;
      const r = run(own, tests), red = r.ok || r.interrupted ? [] : failedNames(r.out);
      if (!red.length) return null;
      const main = tree('head-main-tree', o.main);
      if (!main) return null; // whose red it is cannot be told here: the merge goes on and the solved head is measured as before
      // A test file main rewrote since the branch began may be cured by the merge itself (12-26 replay: #51781 was green at its head on one server
      // and red on another, in a file main had changed): only a file main left alone speaks for the branch.
      const mains = new Set(gitAt(repo)(['diff', '--no-renames', '--name-only', `${o.head}...${o.main}`, '--', ...tests]).stdout.split('\n').filter(Boolean)), files = failedFiles(r.out);
      const there = failedNames(run(main, tests.filter(t => existsSync(join(main, t)))).out), mine = red.filter(n => !there.includes(n) && files.has(n) && !mains.has(files.get(n)!));
      return mine.length ? { red: mine, text: failureText(placeless(r.out, own), mine) } : null;
    } finally { for (const back of backs.reverse()) back(); }
  };
}

export function testsOnThisHost(repo: string, scratch: string) {
  const env = testEnv(), testRun = testRunIn(env);
  const baseline = new Map<string, { tests?: Ran; scenes: Map<string, Ran> }>();
  return (o: { worktree: string; files: readonly string[]; main: string }): { ok: boolean; why: string; unmeasured?: true; red?: true; mainUnmeasured?: true } => {
    const mains: string[] = []; // red on main: said in the receipt, and no reason to stop
    const tests = focusedTests(o.worktree, o.files), declared = scenesOf(gitAt(o.worktree), o.files, p => readFileSync(join(o.worktree, p), 'utf8'), parse);
    // as many as one solve may run: a red one among them stops the merge, and the rest are left to the landing line, which is said
    const scenes = declared.slice(0, SCENES_MAX);
    if (!tests.length && !scenes.length) return { ok: false, unmeasured: true, why: 'no test or scene of the branch measures it' };
    const mainTree = join(scratch, 'main-tree'), backs = [lendPackages(repo, o.worktree)];
    const key = JSON.stringify([o.main, tests, scenes]), cached = baseline.get(key) ?? { scenes: new Map<string, Ran>() };
    baseline.set(key, cached);
    /** The same run on main, only when something is red here. */
    const onMain = <T>(ask: (tree: string) => T): T | undefined => {
      if (!existsSync(mainTree)) {
        if (gitAt(repo)(['worktree', 'add', '-q', '--detach', mainTree, o.main]).status !== 0) return undefined;
        backs.push(() => { gitAt(repo)(['worktree', 'remove', '--force', mainTree]); }, lendPackages(repo, mainTree));
      }
      return ask(mainTree);
    };
    try {
      if (tests.length) {
        const r = testRun(o.worktree, tests);
        if (!r.ok) {
          if (r.interrupted) return { ok: false, unmeasured: true, why: 'not measured: test run did not finish' };
          const red = failuresByFile(r.out);
          if (!red.length || red.some(n => !n.file)) return { ok: false, red: true, why: `${tests.join(', ')}: ${failureText(placeless(r.out, o.worktree), red.map(n => n.name))}` };
          const there = cached.tests ?? onMain(tree => {
            const present = tests.filter(t => existsSync(join(tree, t)));
            return present.length ? testRun(tree, present) : { ok: true, out: '' };
          });
          if (there) cached.tests = there;
          if (!there || there.interrupted || (!there.ok && (!failedNames(there.out).length || /Unhandled error between tests|\b[1-9]\d* errors?\b|error: (?:Cannot find|Module not found|Unexpected)/iu.test(there.out))))
            return { ok: false, unmeasured: true, mainUnmeasured: true, why: 'not measured: main test run did not finish or a file did not load' };
          const theirs = new Set(failuresByFile(there.out).map(n => JSON.stringify([n.file, n.name])));
          const same = (n: { file: string; name: string }): boolean => theirs.has(JSON.stringify([n.file, n.name]));
          const mine = red.filter(n => !same(n));
          mains.push(...red.filter(same).map(n => `${n.file}: ${n.name}`));
          if (mine.length) return { ok: false, red: true as const, why: `${mine.slice(0, 5).map(n => `${n.file}: ${n.name}`).join(' · ')}: ${failureText(placeless(r.out, o.worktree), mine.map(n => n.name))}` };

        }
      }
      for (const s of scenes) {
        const r = sceneRun(o.worktree, s, join(scratch, 'scenes'), env);
        if (r.ok) continue;
        if (r.interrupted) return { ok: false, unmeasured: true, why: `not measured: ${s} interrupted` };
        const id = s.split('/')[1]!;
        const there = cached.scenes.get(s) ?? onMain(tree => sceneRun(tree, s, join(scratch, 'scenes-main'), env));
        if (there) cached.scenes.set(s, there);
        if (!there || there.interrupted || (!there.ok && !there.out.split('\n').some(l => l.startsWith(`FAIL ${id} `))))
          return { ok: false, unmeasured: true, mainUnmeasured: true, why: `not measured: main scene ${s} did not answer` };
        if (there.ok) return { ok: false, red: true, why: `${s}: ${placeless(r.out, o.worktree).slice(-600)}` };

        mains.push(s);
      }
    } finally { for (const back of backs.reverse()) back(); }
    const all = scenes.length === declared.length;
    return { ok: all, ...(all ? {} : { unmeasured: true as const }), why: `${tests.length} test file(s), ${scenes.length}${all ? '' : ` of ${declared.length}`} scene(s)${mains.length ? `, red on main ${o.main}: ${mains.join(', ')}` : ''}` }; // not-policy: names shown
  };
}
