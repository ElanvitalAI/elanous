// Local, durable record of a host-started recovery drill. This module never changes
// the door, power, guest mode, or any service; callers supply observations.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DRILL_LIMIT_MS = 600_000; // not-policy: the host's ten-minute rehearsal target
export interface DrillStep { id: string; name: string; elapsedMs: number | null }
export interface DrillRun { startedAt: number; steps: DrillStep[]; finishedAt: number | null }
interface DrillFile { runs: DrillRun[] }
const path = (root: string) => join(root, 'device-door', 'guest-drills.json');
const lockPath = (root: string) => `${path(root)}.lock`;
const LOCK_WAIT_MS = 10; // not-policy: bounded retry sleep for a local file lock
const LOCK_TIMEOUT_MS = 5_000; // not-policy: bounded retry budget so a stale lock cannot hang the CLI
const STALE_LOCK_MS = 30_000; // not-policy: stale lock cleanup window for a crashed local process

function ensureDirectory(root: string): void {
  mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
}

function withRecordLock<T>(root: string, work: () => T): T {
  ensureDirectory(root);
  const lock = lockPath(root);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (true) {
    try {
      mkdirSync(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmSync(lock, { recursive: true, force: true });
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
      }
      if (Date.now() >= deadline) throw new Error('Drill record is busy; try again.');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_WAIT_MS); // Allow the lock holder to finish before retrying.
    }
  }
  try { return work(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

export function readDrills(root: string): DrillRun[] {
  try {
    const value = JSON.parse(readFileSync(path(root), 'utf8')) as DrillFile;
    if (!value || !Array.isArray(value.runs)) throw new Error('Invalid drill record');
    return value.runs;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
function save(root: string, runs: DrillRun[]): void {
  ensureDirectory(root);
  const temp = `${path(root)}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ runs }), { mode: 0o600 });
  renameSync(temp, path(root));
}
/** Start anew, preserving previous records. Screen identities are captured at start. */
export function startDrill(root: string, screens: readonly { id: string; name: string }[], now = Date.now()): DrillRun {
  const steps: DrillStep[] = [
    { id: 'elanous', name: 'Elanous', elapsedMs: null },
    { id: 'internet', name: '인터넷', elapsedMs: null },
    { id: 'ai', name: 'AI', elapsedMs: null },
    { id: 'door', name: '문', elapsedMs: null },
    ...screens.map((s) => ({ id: `screen:${s.id}`, name: s.name, elapsedMs: null })),
    { id: 'guest-mode', name: '손님 모드', elapsedMs: null },
  ];
  if (new Set(steps.map((s) => s.id)).size !== steps.length) throw new Error('Duplicate drill step');
  const run: DrillRun = { startedAt: now, steps, finishedAt: null };
  return withRecordLock(root, () => {
    save(root, [...readDrills(root), run]);
    return run;
  });
}
/** Record only first successful observations, and never create a drill implicitly. */
export function observeDrill(root: string, ready: readonly string[], now = Date.now()): DrillRun | null {
  return withRecordLock(root, () => {
    const runs = readDrills(root), run = runs.at(-1);
    if (!run || run.finishedAt !== null) return null;
    const elapsed = Math.max(0, now - run.startedAt);
    // An observation after the deadline cannot establish that a step was ready in time.
    if (elapsed <= DRILL_LIMIT_MS) for (const step of run.steps) {
      if (step.elapsedMs === null && ready.includes(step.id)) step.elapsedMs = elapsed;
    }
    if (run.steps.every((s) => s.elapsedMs !== null) || elapsed >= DRILL_LIMIT_MS) run.finishedAt = now;
    save(root, runs); return run;
  });
}
export function formatDrill(run: DrillRun): string[] {
  const seconds = (ms: number) => `${Math.floor(ms / 1000)}초`;
  const lines = run.steps.map((s) => `${s.name}: ${s.elapsedMs === null ? (run.finishedAt === null ? '기다리는 중' : '돌아오지 않음') : seconds(s.elapsedMs)}`);
  if (run.finishedAt !== null) {
    const missing = run.steps.filter((s) => s.elapsedMs === null);
    if (missing.length) lines.push(`완료하지 못함: ${missing.map((s) => s.name).join(', ')}`);
    else {
      const slowest = run.steps.reduce((a, b) => a.elapsedMs! >= b.elapsedMs! ? a : b);
      const total = Math.max(...run.steps.map((s) => s.elapsedMs!));
      lines.push(`모두 ${Math.floor(total / 60_000)}분 ${Math.floor(total / 1000) % 60}초`, `가장 느림: ${slowest.name} ${seconds(slowest.elapsedMs!)}`);
    }
  }
  return lines;
}
