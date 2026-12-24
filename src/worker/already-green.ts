/**
 * MAIN-RED-ALREADY-GREEN — a goal that repairs one failing test asks that test before it asks a brain. Between the failure and the launch somebody
 * else has often repaired it (12-23: 7 of the 20 goals that reached a working brain), and a body that finds nothing to do costs a session and
 * ends as a failure. The test is the only witness: a run that fails, is cut, or runs no test at all starts the body as before. A server that cannot
 * fetch the commit gives the goal back for another one.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { attachCapsuleDependencies } from './capsule-dependencies.js';
import { capsuleBaseSyncPolicy, ensureCapsuleCommit } from './fleet-child-harness-worktree.js';
import { workLimits } from './work-limits.js';

/** The test file a goal may name: a path of the repository, never an option or a way out of it. */
export const redTestFile = (v: unknown): string | null =>
  typeof v === 'string' && /^[\w@][\w@./-]*\.test\.[cm]?tsx?$/u.test(v) && !v.split('/').includes('..') ? v : null;

/** The line a goal's text carries for the test it repairs. The worker asks that test before it asks a brain, and open-rows.ts asks it again at the end (MISSION-ASKS-TEST-FIRST):
 *  12-23, two missions found their test green, said so in the words the goal asks for, and were run three times each and given up. */
export const askFirstLine = (goal: string, file: string): string => `\nThe worker runs this test on main before you start: ${file} · ${goal}\nThat test is the proof of this goal: it is run again on your last change, and the goal ends only when it passes. It needs no new scene.\n`;
/** Every test a goal's text names for its end, one line each. */
export const testsOf = (prompt: string): { readonly file: string; readonly goal: string }[] => prompt.split('\n').flatMap(l => askFirstOf(l) ?? []);
/** The path of a named test in this folder. A record may hold a bare name («recipe-read.test.ts»): it counts when one file has that name. */
export function testPathIn(folder: string, file: string): string | null {
  if (existsSync(join(folder, file))) return file;
  if (file.includes('/')) return null;
  const found = execFileSync('git', ['-C', folder, 'ls-files', '--', file, `**/${file}`], { encoding: 'utf8', timeout: 30_000 }).split('\n').filter(f => f && existsSync(join(folder, f)));
  return found.length === 1 ? found[0]! : null;
}
export function askFirstOf(prompt: string): { readonly file: string; readonly goal: string } | null {
  const m = /^The worker runs this test on main before you start: (\S+) · ([\w.-]+)$/mu.exec(prompt), file = redTestFile(m?.[1]);
  return m && file ? { file, goal: m[2]! } : null;
}

/** How many tests passed when the whole file is green · null = it is not known to be green. */
export function passesNow(file: string, start: (argv: readonly string[]) => ChildProcess, signal: AbortSignal): Promise<number | null> {
  return new Promise(resolve => {
    let said = '', child: ChildProcess;
    const end = (n: number | null) => { signal.removeEventListener('abort', cut); resolve(n); };
    const cut = () => { child?.kill('SIGKILL'); end(null); };
    signal.addEventListener('abort', cut, { once: true });
    try { child = start([process.execPath, 'test', `./${file}`]); } catch { end(null); return; }
    for (const out of [child.stdout, child.stderr]) out?.on('data', (b: Buffer) => { said = (said + b.toString()).slice(-20_000); });
    child.on('error', () => end(null));
    child.on('close', code => {
      const passed = Number(/^\s*(\d+) pass$/mu.exec(said)?.[1] ?? 0);
      end(code === 0 && passed > 0 && /^\s*0 fail$/mu.test(said) && !/^\s*[1-9]\d* skip$/mu.test(said) ? passed : null);
    });
  });
}

/** What a server learned about a goal's red test. Only `green` ends the goal; `no-commit` belongs to a server that can fetch it. */
export type RedTestAnswer =
  | { readonly word: 'green'; /** the receipt HQ reads */ readonly said: string }
  | { readonly word: 'unsteady'; /** a line for the body that repairs it */ readonly said: string }
  | { readonly word: 'no-commit' | 'not-green' | 'unread'; readonly said: string };
/** One green run may be luck: the goal ends only when each of these runs is green. */
export const RUNS = 3;
/** How a goal's text says that its test gave both answers. */
export const UNSTEADY = 'is unsteady on';

/** Run the file on today's main (or the goal's own base) in a folder of its own. */
export async function askRedTest(q: { readonly repo: string | null; readonly file: string; readonly goal: string; readonly base?: string; readonly most: number }): Promise<RedTestAnswer> {
  if (!q.repo) return { word: 'unread', said: 'this server has no repository' };
  const repo = q.repo, sync = capsuleBaseSyncPolicy();
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: sync.timeoutMs }).trim();
  const folder = join(repo, '.worktrees', 'already-green', randomUUID()), home = mkdtempSync(join(tmpdir(), 'already-green-'));
  const answer = (a: RedTestAnswer, more: Record<string, unknown> = {}): RedTestAnswer => { debug.log('worker.launch', a.word === 'no-commit' || a.word === 'unread' ? 'red-test-unread' : 'red-test-asked', { goal: q.goal, file: q.file, word: a.word, ...more }); return a; };
  try {
    // TEST-ASKED-AFTER-FETCH: HQ names a commit of today, which this server often does not hold yet. That one commit is fetched before it is read.
    let sha: string;
    try {
      const named = q.base ?? /^[a-f0-9]{40}(?=\s)/.exec(git('ls-remote', sync.remote, 'refs/heads/main'))![0];
      ensureCapsuleCommit(repo, named, (cwd, args, ms) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: ms }));
      sha = git('rev-parse', '--verify', `${named}^{commit}`);
    } catch (error) { return answer({ word: 'no-commit', said: `subagent-main-unavailable: ${q.base ?? 'main'} could not be fetched for ${q.file}` }, { error: String(error).slice(0, 300) }); }
    mkdirSync(join(repo, '.worktrees', 'already-green'), { recursive: true });
    git('worktree', 'add', '-q', '--detach', folder, sha);
    // The body's folder gets both dependency trees. Without the one of apps/pwa its tests were red here on every server and green in the body (12-24).
    attachCapsuleDependencies(repo, folder);
    const file = testPathIn(folder, q.file);
    if (!file) return answer({ word: 'not-green', said: `${q.file} is not one file of this commit` }, { sha });
    const { PATH, HOME, LANG } = process.env, runs: (number | null)[] = [], signal = AbortSignal.timeout((workLimits().command_default_sec ?? q.most) * 1000);
    while (runs.length < RUNS && !runs.includes(null)) runs.push(await passesNow(file, argv => spawn(argv[0]!, argv.slice(1), { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'],
      env: { NODE_ENV: 'test', PATH, HOME, LANG, TMPDIR: home, ELANOUS_RUNTIME_ROOT: folder, ELANOUS_STATE_DIR: home, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: home } }), signal));
    const facts = { sha, runs, passed: runs.at(-1) };
    if (!runs.includes(null)) return answer({ word: 'green', said: `${q.file} is green on main in ${RUNS} of ${RUNS} runs: nothing to repair, no brain was asked.\nCHILD_RESULT ${q.goal} pr=none test-green ${sha} ${Math.min(...runs as number[])} pass 0 fail` }, facts);
    // A run that was cut by the time limit says nothing about the test.
    if (signal.aborted) return answer({ word: 'unread', said: `${q.file} did not finish in time` }, facts);
    if (runs.length > 1) return answer({ word: 'unsteady', said: `\nMeasured on this server just now: ${q.file} ${UNSTEADY} ${sha.slice(0, 12)}. Run ${runs.length} was not green, the ${runs.length - 1} before it were. Find what makes the same code give both answers.\n` }, facts);
    return answer({ word: 'not-green', said: `${q.file} is not green` }, facts);
  } catch (error) {
    return answer({ word: 'unread', said: `${q.file} could not be run` }, { error: String(error).slice(0, 300) });
  } finally {
    try { git('worktree', 'remove', '--force', folder); } catch { /* never made, or left for the folder cleaner */ }
    rmSync(home, { recursive: true, force: true });
  }
}
/** The receipt HQ reads, or null = start the body. */
export const greenAlready = async (q: Parameters<typeof askRedTest>[0]): Promise<string | null> => { const a = await askRedTest(q); return a.word === 'green' ? a.said : null; };
