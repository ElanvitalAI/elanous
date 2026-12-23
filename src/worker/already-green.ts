/**
 * MAIN-RED-ALREADY-GREEN — a goal that repairs one failing test asks that test before it asks a brain. Between the failure and the launch somebody
 * else has often repaired it (12-23: 7 of the 20 goals that reached a working brain), and a body that finds nothing to do costs a session and
 * ends as a failure. The test is the only witness: a run that fails, is cut, or runs no test at all starts the body as before.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { capsuleBaseSyncPolicy } from './fleet-child-harness-worktree.js';
import { workLimits } from './work-limits.js';

/** The test file a goal may name: a path of the repository, never an option or a way out of it. */
export const redTestFile = (v: unknown): string | null =>
  typeof v === 'string' && /^[\w@][\w@./-]*\.test\.[cm]?tsx?$/u.test(v) && !v.split('/').includes('..') ? v : null;

/** The line a mission's text carries for the test it repairs. The mission's worker asks that test before it asks a brain (MISSION-ASKS-TEST-FIRST):
 *  12-23, two missions found their test green, said so in the words the goal asks for, and were run three times each and given up. */
export const askFirstLine = (goal: string, file: string): string => `\nThe worker runs this test on main before you start: ${file} · ${goal}\n`;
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
      end(code === 0 && passed > 0 && /^\s*0 fail$/mu.test(said) ? passed : null);
    });
  });
}

/** Run the file on today's main (or the goal's own base) in a folder of its own. Returns the receipt HQ reads, or null = start the body. */
export async function greenAlready(q: { readonly repo: string | null; readonly file: string; readonly goal: string; readonly base?: string; readonly most: number }): Promise<string | null> {
  if (!q.repo) return null;
  const repo = q.repo, sync = capsuleBaseSyncPolicy();
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: sync.timeoutMs }).trim();
  const folder = join(repo, '.worktrees', 'already-green', randomUUID()), home = mkdtempSync(join(tmpdir(), 'already-green-'));
  try {
    const sha = q.base ? git('rev-parse', '--verify', `${q.base}^{commit}`) : /^[a-f0-9]{40}(?=\s)/.exec(git('ls-remote', sync.remote, 'refs/heads/main'))![0];
    try { git('cat-file', '-e', `${sha}^{commit}`); } catch { git('fetch', '-q', '--no-write-fetch-head', sync.remote, sha); }
    mkdirSync(join(repo, '.worktrees', 'already-green'), { recursive: true });
    git('worktree', 'add', '-q', '--detach', folder, sha);
    const { PATH, HOME, LANG } = process.env;
    const passed = await passesNow(q.file, argv => spawn(argv[0]!, argv.slice(1), { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'],
      env: { NODE_ENV: 'test', PATH, HOME, LANG, TMPDIR: home, ELANOUS_RUNTIME_ROOT: folder, ELANOUS_STATE_DIR: home, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: home } }),
    AbortSignal.timeout((workLimits().command_default_sec ?? q.most) * 1000));
    debug.log('worker.launch', 'red-test-asked', { goal: q.goal, file: q.file, sha, passed });
    return passed === null ? null : `${q.file} is green on main: nothing to do, no brain was asked.\nCHILD_RESULT ${q.goal} pr=none test-green ${sha} ${passed} pass 0 fail`;
  } catch (error) {
    debug.log('worker.launch', 'red-test-unread', { goal: q.goal, file: q.file, error: String(error).slice(0, 300) });
    return null;
  } finally {
    try { git('worktree', 'remove', '--force', folder); } catch { /* never made, or left for the folder cleaner */ }
    rmSync(home, { recursive: true, force: true });
  }
}
