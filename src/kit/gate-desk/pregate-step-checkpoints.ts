import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deskRoot } from './paths.js';

export const STEP_CHECKPOINT_PREFIX = '__GATE_DESK_STEP__ ';

export interface PregateStep {
  readonly name: string;
  readonly exit: number;
  readonly signal?: string;
  readonly sec?: number;
  readonly timedOut?: boolean;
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
