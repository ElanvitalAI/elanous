import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import { deskRoot } from './paths.js';

export const STEP_CHECKPOINT_PREFIX = '__GATE_DESK_STEP__ ';

export interface PregateStep {
  readonly name: string;
  readonly exit: number;
  readonly signal?: string;
  readonly sec?: number;
  readonly timedOut?: boolean;
  /** A scene found no place for its type check: this server measured nothing. */
  readonly noTypeRoom?: boolean;
  readonly timeoutTests?: readonly string[];
  /** Of the tests that import a changed file: how many there were, and which were left to the check after landing. */
  readonly beside?: { readonly of: number; readonly left: readonly string[] };
}

export interface PregateStepCheckpoint {
  readonly name: string;
  readonly inputHash: string;
  readonly step: PregateStep;
  readonly output?: string;
  readonly focusedRaw?: string;
  readonly baselineFocusedRaw?: string;
  readonly focusedBaseline?: unknown;
  readonly changedTscRaw?: string;
  readonly ratchetBaseline?: unknown;
  /** The main the step was measured on, and when it ended (ms). */
  readonly main?: string;
  readonly at?: number;
}

const PR_RE = /^\d+$/u;
const HEAD_RE = /^[0-9a-f]{7,40}$/iu;
const SHA256_RE = /^[0-9a-f]{64}$/u;

export function isValidStepCheckpoint(v: unknown): v is PregateStepCheckpoint {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  if (typeof c.name !== 'string' || !c.name) return false;
  if (typeof c.inputHash !== 'string' || !SHA256_RE.test(c.inputHash)) return false;
  if (!c.step || typeof c.step !== 'object') return false;
  const s = c.step as Record<string, unknown>;
  if (s.name !== c.name || typeof s.exit !== 'number' || !Number.isFinite(s.exit)) return false;
  if (s.exit !== 0 || s.signal || s.timedOut) return false;
  if (c.name === 'changed-tsc' && s.exit !== 0 && typeof c.changedTscRaw === 'string'
    && !/\berror TS\d+/u.test(c.changedTscRaw)
    && /TSC_SLOT refused [^\n]*reason=(?:no-free-slot|never-fits)\b/u.test(c.changedTscRaw)) return false;
  return true;
}

export function parseStepCheckpointsFromStdout(stdout: string): PregateStepCheckpoint[] {
  if (!stdout) return [];
  const byName = new Map<string, PregateStepCheckpoint>();
  // A trailing fragment is not a checkpoint, even if it happens to be valid JSON.
  const lines = stdout.split(/\r?\n/u);
  lines.pop();
  for (const line of lines) {
    if (!line.startsWith(STEP_CHECKPOINT_PREFIX)) continue;
    try {
      const parsed = JSON.parse(line.slice(STEP_CHECKPOINT_PREFIX.length)) as unknown;
      if (isValidStepCheckpoint(parsed)) byName.set(parsed.name, parsed);
    } catch {
      // Ignore malformed checkpoint lines; never fabricate a passed step.
    }
  }
  return [...byName.values()];
}

export function stepCheckpointPath(stateRoot: string, pr: string, head: string): string | null {
  if (!PR_RE.test(pr) || !HEAD_RE.test(head)) return null;
  return join(deskRoot(stateRoot), 'step-checkpoints', `pregate-${pr}-${head.toLowerCase()}.json`);
}

const stopFile = (stateRoot: string, pr: string, head: string): string | null => stepCheckpointPath(stateRoot, pr, head)?.replace(/\.json$/u, '.stopped') ?? null;
/** When the desk saw the last attempt of this check stop. Only a check with finished steps has something to go on with. */
export function markPregateStopped(stateRoot: string, pr: string, head: string, atMs: number): void {
  const file = stopFile(stateRoot, pr, head);
  if (file && existsSync(stepCheckpointPath(stateRoot, pr, head)!)) writeFileSync(file, String(atMs));
}
export function pregateStoppedAt(stateRoot: string, pr: string, head: string): number | undefined {
  try { const at = Number(readFileSync(stopFile(stateRoot, pr, head)!, 'utf8')); return at > 0 ? at : undefined; } catch { return undefined; }
}

function readCheckpointFile(path: string): PregateStepCheckpoint[] {
  if (!existsSync(path)) return [];
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { schema?: unknown; checkpoints?: unknown };
    if (raw?.schema !== 1 || !Array.isArray(raw.checkpoints)) return [];
    return raw.checkpoints.filter(isValidStepCheckpoint);
  } catch {
    return [];
  }
}

export function loadPregateStepCheckpoints(stateRoot: string, pr: string, head: string): PregateStepCheckpoint[] {
  const path = stepCheckpointPath(stateRoot, pr, head);
  return path ? readCheckpointFile(path) : [];
}

/** Atomically merge and persist finished step checkpoints for a (pr, head) check. */
export function savePregateStepCheckpoints(
  stateRoot: string,
  pr: string,
  head: string,
  checkpoints: readonly PregateStepCheckpoint[],
): void {
  const valid = checkpoints.filter(isValidStepCheckpoint);
  if (!valid.length) return;
  const path = stepCheckpointPath(stateRoot, pr, head);
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  const deadline = Date.now() + 5_000;
  let held = false;
  while (Date.now() <= deadline) {
    try {
      writeFileSync(lock, String(Date.now()), { flag: 'wx' });
      held = true;
      break;
    } catch {
      try {
        if (Date.now() - Number(readFileSync(lock, 'utf8')) > 30_000) rmSync(lock, { force: true });
      } catch { /* raced */ }
    }
  }
  try {
    const merged = new Map<string, PregateStepCheckpoint>();
    for (const cp of readCheckpointFile(path)) merged.set(cp.name, cp);
    for (const cp of valid) merged.set(cp.name, cp);
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ schema: 1, checkpoints: [...merged.values()] }));
    renameSync(tmp, path);
  } finally {
    if (held) rmSync(lock, { force: true });
  }
}

/** One argument of a program may have this many bytes on Linux, its closing NUL included. */
const ARGUMENT_BYTES = 128 * 1024; // not-policy: a fixed limit of the Linux kernel (MAX_ARG_STRLEN), not a value of ours
const SPARE_BYTES = 8 * 1024; // not-policy: room for the text that a batch of landed heads puts around the script

/** RESUMED-CHECK-STARTS (12-28: 26 of the checks that were to go on after a stop ended in 30 hours before their first line, «bun: Argument list too
 *  long»). S: the finished steps travel inside the script, which is one argument. Q: the log of one test run is up to 700 KB. A: they are packed, and
 *  while they do not fit beside the `script` the largest one stays at home and that step runs again. Observation: `names`. Decision: the size.
 *  Recovery: a step that did not travel is measured, never taken as passed. */
export function packStepCheckpoints(checkpoints: readonly PregateStepCheckpoint[], script: string): { data: string; names: string[] } {
  const room = ARGUMENT_BYTES - SPARE_BYTES - Buffer.byteLength(script);
  const pack = (list: readonly PregateStepCheckpoint[]): string => brotliCompressSync(JSON.stringify(list.map(c => [c.name, c])),
    { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }).toString('base64'); // not-policy: a codec setting; the limit above decides
  const left = [...checkpoints].sort((a, b) => JSON.stringify(a).length - JSON.stringify(b).length);
  let data = pack(left);
  while (left.length && data.length > room) { left.pop(); data = pack(left); }
  return { data, names: left.map(c => c.name) };
}

const LONG_STEPS = ['ratchet', 'focused', 'changed-tsc'];
/** RESUMED-CHECK-KEEPS-ITS-MAIN: the finished steps of a stopped attempt answer for the main they ran on, and main moves every few minutes: a second
 *  attempt on the main of now did all of them again and ran out of the same time. An attempt of the same job goes on with the main of the stopped one.
 *  Its receipt names that main, as if the first attempt had not been stopped. `undefined` = the main of now: another job, or a check that stopped longer
 *  than `maxAgeMs` ago (its own running time does not count), or `moved`: main has changed a file these steps measured. */
export function resumedMain(checkpoints: readonly PregateStepCheckpoint[], job: { readonly attempt: number; readonly submittedAt: string }, nowMs: number, maxAgeMs: number,
  stoppedAt?: number, moved: (main: string, steps: readonly PregateStepCheckpoint[]) => boolean = () => false): string | undefined {
  if (job.attempt < 2) return undefined;
  const ours = checkpoints.filter(c => LONG_STEPS.includes(c.name) && /^[0-9a-f]{40}$/u.test(c.main ?? '') && Number.isFinite(c.at) && c.at! >= Date.parse(job.submittedAt));
  const last = ours.sort((a, b) => b.at! - a.at!)[0], main = last?.main;
  return main && nowMs - Math.max(last!.at!, stoppedAt ?? 0) <= maxAgeMs && !moved(main, ours.filter(c => c.main === main)) ? main : undefined;
}
/** The files the finished steps measured, as far as they name them: what the PR changes, and the test files that ran. `undefined` = cannot be read. */
export function changedUnderSteps(git: (args: string[]) => { status: number | null; stdout: string }, main: string, head: string, steps: readonly PregateStepCheckpoint[]): string[] | undefined {
  const names = (range: string): string[] | undefined => { const r = git(['diff', '--name-only', '-z', range]); return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : undefined; };
  const moved = names(`${main}..origin/main`), changed = names(`${main}...${head}`);
  if (!moved || !changed) return undefined;
  const ran = steps.flatMap(c => [...(c.focusedRaw ?? '').matchAll(/^(\S+\.(?:test|spec)\.[cm]?[jt]sx?):$/gmu)].map(m => m[1]!));
  const measured = new Set([...changed, ...ran]);
  return moved.filter(f => measured.has(f));
}
