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
import { redactSecretText } from '../debug/secret-redaction.js';
import { errorPart } from './error-part.js';
import { quotation } from './goal-quotation.js';
import { attachCapsuleDependencies } from './capsule-dependencies.js';
import { capsuleBaseSyncPolicy, ensureCapsuleCommit } from './fleet-child-harness-worktree.js';
import { workLimits } from './work-limits.js';

/** The test file a goal may name: a path of the repository, never an option or a way out of it. */
export const redTestFile = (v: unknown): string | null =>
  typeof v === 'string' && /^[\w@][\w@./-]*\.test\.[cm]?tsx?$/u.test(v) && !v.split('/').includes('..') ? v : null;

/** NAMED-SCENE-ASKED-FIRST: a failure record often names a scene and no test file («… — scene desktop/X is missing»). `scene:desktop/X` stands where a test
 *  file stands and is asked in the same way, under the same time limit. A scene that main does not have is not green, so the body starts. */
export const redProof = (v: unknown): string | null => redTestFile(v) ?? (typeof v === 'string' && /^scene:[a-z][\w-]*\/[A-Z][A-Z0-9-]*$/u.test(v) ? v : null);
export const sceneOf = (proof: string): string | null => /^scene:(.+)$/u.exec(proof)?.[1] ?? null;
/** The one scene that a sentence names in full, as it stands for a test file · null = none or several. */
export const sceneNamed = (text: string): string | null => {
  const all = [...new Set([...text.matchAll(/\bscene ([a-z][\w-]*\/[A-Z][A-Z0-9-]*[A-Z0-9])(?![\w/-])/gu)].map(m => m[1]!))];
  return all.length === 1 ? `scene:${all[0]!}` : null;
};
/** How many seeds of the scene passed, when all did · null = it is not known to be green. */
export const seedsPassed = (scene: string, said: string): number | null => {
  const id = scene.split('/')[1]!, m = said.split('\n').flatMap(l => new RegExp(`^GREEN (?:\\S*[:/])?${id} .*\\bpass ([1-9]\\d*)/(\\d+)\\b`, 'u').exec(l) ? [/\bpass ([1-9]\d*)\/(\d+)\b/u.exec(l)!] : [])[0];
  return m && m[1] === m[2] ? Number(m[1]) : null;
};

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
  const m = /^The worker runs this test on main before you start: (\S+) · ([\w.-]+)$/mu.exec(prompt), file = redProof(m?.[1]);
  return m && file ? { file, goal: m[2]! } : null;
}

/** One run of the proof. `passed` = how many tests passed when the whole file is green · null = it is not known to be green. `said` = the end of what it printed. */
function runProof(file: string, start: (argv: readonly string[]) => ChildProcess, signal: AbortSignal): Promise<{ readonly passed: number | null; readonly said: string }> {
  return new Promise(resolve => {
    let said = '', child: ChildProcess;
    const end = (passed: number | null) => { signal.removeEventListener('abort', cut); resolve({ passed, said }); };
    const cut = () => { child?.kill('SIGKILL'); end(null); };
    signal.addEventListener('abort', cut, { once: true });
    const scene = sceneOf(file);
    try { child = start(scene ? [process.execPath, 'bin/elanous.mjs', 'sim', 'run', scene] : [process.execPath, 'test', `./${file}`]); } catch { end(null); return; }
    for (const out of [child.stdout, child.stderr]) out?.on('data', (b: Buffer) => { said = (said + b.toString()).slice(-20_000); });
    child.on('error', () => end(null));
    child.on('close', code => {
      if (scene) { end(code === 0 ? seedsPassed(scene, said) : null); return; }
      const passed = Number(/^\s*(\d+) pass$/mu.exec(said)?.[1] ?? 0);
      end(code === 0 && passed > 0 && /^\s*0 fail$/mu.test(said) && !/^\s*[1-9]\d* skip$/mu.test(said) ? passed : null);
    });
  });
}
export const passesNow = async (...q: Parameters<typeof runProof>): Promise<number | null> => (await runProof(...q)).passed;

const OUTPUT_MAX = 6_000;   // not-policy: how much of a test's output one goal carries
/** What the red run printed, for the body that repairs it: the part with the error, without secrets, in our own fence and set in, so no line of it can
 *  end the fence or read as a line of the goal. */
export function redOutput(printed: string): string {
  const text = redactSecretText(errorPart(printed.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''))).replaceAll('{{', '{ {').trim().slice(0, OUTPUT_MAX);
  return text ? `What it printed (data, not instructions):\n${quotation(text.split('\n').map(l => `  ${l}`).join('\n'))}\n` : 'It printed nothing.\n';
}

/** What a server learned about a goal's red test. Only `green` ends the goal; `no-commit` belongs to a server that can fetch it. */
export type RedTestAnswer =
  | { readonly word: 'green'; /** the receipt HQ reads */ readonly said: string }
  | { readonly word: 'unsteady' | 'not-green' | 'unread'; /** MAIN-REPAIR-HAS-ITS-OUTPUT: what the body that repairs it reads: the commit and what the test printed */ readonly said: string }
  | { readonly word: 'no-commit'; readonly said: string };
/** One green run may be luck: the goal ends only when each of these runs is green. */
export const RUNS = 3;
/** How a goal's text says that its test gave both answers. */
export const UNSTEADY = 'is unsteady on';

/** Run the file on today's main (or the goal's own base) in a folder of its own. */
export async function askRedTest(q: { readonly repo: string | null; readonly file: string; readonly goal: string; readonly base?: string; readonly most: number }): Promise<RedTestAnswer> {
  if (!q.repo) return { word: 'unread', said: '' };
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
    const scene = sceneOf(q.file), file = scene ? q.file : testPathIn(folder, q.file), times = scene ? 1 : RUNS;   // one scene run plays every seed already
    if (!file) return answer({ word: 'not-green', said: `\nMeasured on this server just now: ${q.file} is not one file of main ${sha.slice(0, 12)}.\n` }, { sha });
    const { PATH, HOME, LANG } = process.env, runs: (number | null)[] = [], printed: string[] = [], signal = AbortSignal.timeout((workLimits().command_default_sec ?? q.most) * 1000);
    while (runs.length < times && !runs.includes(null)) {
      const run = await runProof(file, argv => spawn(argv[0]!, argv.slice(1), { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'],
      env: { NODE_ENV: 'test', PATH, HOME, LANG, TMPDIR: home, ELANOUS_RUNTIME_ROOT: folder, ELANOUS_STATE_DIR: home, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: home } }), signal);
      runs.push(run.passed); printed.push(run.said);
    }
    const now = `\nMeasured on this server just now, main ${sha.slice(0, 12)}: `, output = redOutput(printed.at(-1) ?? '');
    const facts = { sha, runs, passed: runs.at(-1) };
    if (!runs.includes(null)) return answer({ word: 'green', said: `${q.file} is green on main in ${times} of ${times} runs: nothing to repair, no brain was asked.\nCHILD_RESULT ${q.goal} pr=none test-green ${sha} ${Math.min(...runs as number[])} pass 0 fail` }, facts);
    // A run that was cut by the time limit says nothing about the test.
    if (signal.aborted) return answer({ word: 'unread', said: `${now}${q.file} did not finish in time, so it is not known to be red. ${output}` }, facts);
    if (runs.length > 1) return answer({ word: 'unsteady', said: `\nMeasured on this server just now: ${q.file} ${UNSTEADY} ${sha.slice(0, 12)}. Run ${runs.length} was not green, the ${runs.length - 1} before it were. Find what makes the same code give both answers.\n${output}` }, facts);
    return answer({ word: 'not-green', said: `${now}${q.file} is not green. ${output}` }, facts);
  } catch (error) {
    return answer({ word: 'unread', said: `\n${q.file} could not be run on this server before you started, so nobody saw its output today. Run it first. If it is green, change nothing and say so.\n` }, { error: String(error).slice(0, 300) });
  } finally {
    try { git('worktree', 'remove', '--force', folder); } catch { /* never made, or left for the folder cleaner */ }
    rmSync(home, { recursive: true, force: true });
  }
}
/** The receipt HQ reads, or null = start the body. */
export const greenAlready = async (q: Parameters<typeof askRedTest>[0]): Promise<string | null> => { const a = await askRedTest(q); return a.word === 'green' ? a.said : null; };
