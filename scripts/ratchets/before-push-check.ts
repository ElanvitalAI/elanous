/**
 * BODY-RUNS-THE-REFUSING-RATCHETS (12-31). The `before_push:` files of graphs/policies/always-ratchets.yaml, run on the commit that
 * is checked out here, and a red compared with the base: the one program for both roads of a fleet body's commit — inside its turn
 * (the fleet runs it when the body says done) and at the fleet's push (the push check in the body's checkout).
 *
 * S: on 30 December 12 of 33 red fleet drafts were red on five slips these files name (two file names that differ only in case,
 *    a wait without its reason, …). The body's own check before shipping ran the test of the list's resolver, not the list.
 * C: all 72 files of the server's step take 290 s on a check server and 6 of them fail without the step's own setting.
 * Q: what can a body's checkout measure in about a minute, with the same words the server's step would say later?
 * A: the files of `before_push:` with ELANOUS_GATE_BASE_SHA = the base. Whatever is red is run once more on the base; a failure the
 *    base has too is not this commit's. The answer is one line of JSON after the mark below.
 *
 * Usage: bun scripts/ratchets/before-push-check.ts --base <commit> [--halves 2] [--timeout-s 300] [--said-max 600] [--rows-max 8]
 * Exit: 0 = green or not measured · 1 = red (a failure of this commit) · 2 = wrong call.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compareFailures } from '../../src/kit/gate-desk/failure-compare.js';
import { loadRatchetPerTestTimeoutMs, resolveBeforePushTests } from './always-ratchets.js';

export const BEFORE_PUSH_MARK = 'BEFORE_PUSH_RATCHETS';
export interface BeforePushRed { readonly test: string; /** what the ratchet printed for it, cut to the asked size */ readonly said: string }
export type BeforePushAnswer =
  | { readonly state: 'green'; readonly files: number; /** failures the base has too */ readonly onBase: number }
  | { readonly state: 'red'; readonly files: number; readonly reds: readonly BeforePushRed[]; readonly more: number }
  | { readonly state: 'unmeasured'; readonly why: string };

interface Run { readonly code: number | null; readonly log: string; readonly junit: string | null; readonly files: readonly string[] }

const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, '');
/** The lines bun printed for one failing test: from the end of the test before it up to its own «(fail)» line. */
export function saidFor(log: string, test: string, max: number): string {
  const lines = plain(log).split(/\r?\n/), leaf = test.split(' > ').at(-1)!;
  const at = lines.findIndex(l => l.startsWith('(fail) ') && l.includes(leaf));
  if (at < 0) return '';
  let from = at;
  while (from > 0 && !/^\((?:pass|fail|skip|todo)\) /u.test(lines[from - 1]!) && !/\.test\.tsx?:$/u.test(lines[from - 1]!.trim())) from--;
  return lines.slice(from, at).filter(l => l.trim() && !/^\s*\d+ \| /u.test(l) && !/^\s+at /u.test(l) && !/^\s*\^+\s*$/u.test(l)).join('\n').trim().slice(0, max);
}

/** Split the files into at most `halves` parts that run side by side (never more than two: a body's server has other work). */
export function partsOf(files: readonly string[], halves: number): string[][] {
  const n = Math.max(1, Math.min(2, Math.floor(halves) || 1, files.length)), parts: string[][] = Array.from({ length: n }, () => []);
  files.forEach((f, i) => parts[i % n]!.push(f));
  return parts;
}

function runTests(cwd: string, files: readonly string[], base: string, perTestMs: number, junit: string, untilMs: number): Promise<Run> {
  return new Promise(done => {
    const left = untilMs - Date.now();
    if (left <= 0) return done({ code: null, log: '', junit: null, files });
    let log = '';
    const child = spawn('bun', ['test', `--timeout=${perTestMs}`, '--reporter=junit', `--reporter-outfile=${junit}`, ...files],
      { cwd, env: { ...process.env, ELANOUS_GATE_BASE_SHA: base }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    // A group of its own, ended by its exact number: what the tests of this run started ends with it (12-27: tests left behind filled servers).
    const stop = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* the group has ended */ } };
    const timer = setTimeout(stop, left); // ends the run at the time the caller gave: a run past it is «not measured»
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { log += String(d); });
    const end = (code: number | null) => { clearTimeout(timer); stop(); done({ code, log, junit: existsSync(junit) ? readFileSync(junit, 'utf8') : null, files }); };
    child.on('error', () => end(null));
    child.on('close', (code, signal) => end(signal ? null : code));
  });
}

export async function beforePushCheck(input: { readonly cwd: string; readonly base: string; readonly halves: number; readonly timeoutMs: number;
  readonly saidMax: number; readonly rowsMax: number }): Promise<BeforePushAnswer> {
  const root = resolve(input.cwd), until = Date.now() + input.timeoutMs;
  let files: string[], perTestMs: number;
  try { files = resolveBeforePushTests(root); perTestMs = loadRatchetPerTestTimeoutMs(root); }
  catch (error) { return { state: 'unmeasured', why: `the list could not be read: ${String(error instanceof Error ? error.message : error).split('\n')[0]!.slice(0, 200)}` }; }
  if (!files.length) return { state: 'unmeasured', why: 'this checkout names no before-push files' };
  const at = mkdtempSync(join(tmpdir(), 'before-push-')), tree = join(at, 'tree');
  try {
    const parts = partsOf(files, input.halves);
    const heads = await Promise.all(parts.map((p, i) => runTests(root, p, input.base, perTestMs, join(at, `head-${i}.xml`), until)));
    if (heads.some(h => h.code === null)) return { state: 'unmeasured', why: 'the files did not finish in the time given' };
    const red = heads.filter(h => h.code !== 0);
    if (!red.length) return { state: 'green', files: files.length, onBase: 0 };
    // What is red here is asked of the base once: a failure the base has too is not this commit's.
    const added = spawnSync('git', ['-c', `core.hooksPath=${devNull}`, 'worktree', 'add', '--quiet', '--detach', tree, input.base], { cwd: root, encoding: 'utf8' });
    if (added.status !== 0) return { state: 'unmeasured', why: `the base could not be checked out: ${(added.stderr || '').trim().split('\n')[0]?.slice(0, 160) ?? ''}` };
    if (existsSync(join(root, 'node_modules'))) symlinkSync(join(root, 'node_modules'), join(tree, 'node_modules'));
    const bases = await Promise.all(red.map((h, i) => runTests(tree, h.files, input.base, perTestMs, join(at, `base-${i}.xml`), until)));
    if (bases.some(b => b.code === null)) return { state: 'unmeasured', why: 'the base did not finish in the time given' };
    const fresh: BeforePushRed[] = []; let onBase = 0, unknown = 0;
    red.forEach((h, i) => {
      const c = compareFailures({ log: h.log, junit: h.junit, files: h.files }, { log: bases[i]!.log, junit: bases[i]!.junit, files: h.files }, true);
      onBase += c.preexisting.length; unknown += c.unknown.length;
      for (const test of c.fresh) fresh.push({ test: test.slice(0, 300), said: saidFor(h.log, test, input.saidMax) });
    });
    if (fresh.length) return { state: 'red', files: files.length, reds: fresh.slice(0, input.rowsMax), more: Math.max(0, fresh.length - input.rowsMax) };
    if (unknown || !onBase) return { state: 'unmeasured', why: 'a run ended red without a failing test that could be read' };
    return { state: 'green', files: files.length, onBase };
  } catch (error) {
    return { state: 'unmeasured', why: `the check itself failed: ${String(error instanceof Error ? error.message : error).split('\n')[0]!.slice(0, 200)}` };
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', tree], { cwd: root });
    rmSync(at, { recursive: true, force: true });
  }
}

/** The answer inside what a caller captured of this program's output · null = no answer there. */
export function readBeforePushAnswer(out: string): BeforePushAnswer | null {
  const line = out.split(/\r?\n/).reverse().find(l => l.startsWith(`${BEFORE_PUSH_MARK} `));
  if (!line) return null;
  try {
    const a = JSON.parse(line.slice(BEFORE_PUSH_MARK.length + 1)) as BeforePushAnswer;
    return a && (a.state === 'green' || a.state === 'unmeasured' || (a.state === 'red' && Array.isArray(a.reds))) ? a : null;
  } catch { return null; }
}

if (import.meta.main) {
  const arg = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const num = (name: string, fallback: number): number => { const v = Number(arg(name)); return Number.isFinite(v) && v > 0 ? v : fallback; };
  const base = arg('--base');
  if (!base || !/^[0-9a-f]{7,40}$/u.test(base)) { console.error('usage: bun scripts/ratchets/before-push-check.ts --base <commit> [--halves 2] [--timeout-s 300] [--said-max 600] [--rows-max 8]'); process.exit(2); }
  // not-policy: the fallbacks of a call by hand; the fleet passes the values of graphs/policies/capsule-rules-gate.yaml body_check
  const answer = await beforePushCheck({ cwd: process.cwd(), base, halves: num('--halves', 2), timeoutMs: num('--timeout-s', 300) * 1000, saidMax: num('--said-max', 600), rowsMax: num('--rows-max', 8) });
  console.log(`${BEFORE_PUSH_MARK} ${JSON.stringify(answer)}`);
  process.exit(answer.state === 'red' ? 1 : 0);
}
