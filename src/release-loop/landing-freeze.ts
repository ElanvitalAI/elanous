import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot, prodInstanceRoot } from '../instance/resolve.js';

export interface LandingFreeze {
  reason: string;
  startedAt: string;
  until: string | null;
  by: string;
  holdLaunches?: boolean;
}

export function landingFreezePath(root = effectiveInstanceRoot()): string {
  return join(root, 'landing-freeze.json');
}

/** Why the freeze file cannot be read, or null. The watch tells the owner; nothing stops for it. */
export function landingFreezeFault(root = effectiveInstanceRoot()): string | null {
  try { parseLandingFreeze(root, new Date()); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
}

/** The freeze in force. A broken file is no freeze: it says so and the landings and launches go on (it used to stop both until a person
 *  repaired it, and nothing told anyone). */
export function readLandingFreeze(root = effectiveInstanceRoot(), now = new Date()): LandingFreeze | null {
  try { return parseLandingFreeze(root, now); }
  catch (error) { debug.log('harness.merge', 'freeze-unreadable', { path: landingFreezePath(root), error: String(error) }); return null; }
}

export function parseLandingFreeze(root: string, now: Date): LandingFreeze | null {
  const path = landingFreezePath(root);
  let text: string;
  // Read without an existence pre-check: a concurrent `freeze off` between the two would surface as ENOENT.
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const record: unknown = JSON.parse(text);
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error(`invalid landing freeze: ${path}`);
  const freeze = record as Partial<LandingFreeze>;
  if (typeof freeze.reason !== 'string' || typeof freeze.by !== 'string' ||
      typeof freeze.startedAt !== 'string' || !Number.isFinite(Date.parse(freeze.startedAt)) ||
      !(freeze.until === null || (typeof freeze.until === 'string' && Number.isFinite(Date.parse(freeze.until)))) ||
      (freeze.holdLaunches !== undefined && typeof freeze.holdLaunches !== 'boolean')) {
    throw new Error(`invalid landing freeze: ${path}`);
  }
  // An expired freeze reads as «off». The file is left alone: deleting it here could race a concurrent `freeze on`
  // that just wrote a new one (only `freeze off` removes it; the next `freeze on` overwrites it).
  // One written without an end (older versions) ends too: nothing stays held because nobody came back.
  const end = freeze.until ? Date.parse(freeze.until) : Date.parse(freeze.startedAt) + landingFreezeDefaultMin() * 60_000;
  if (end <= now.getTime()) return null;
  return { ...freeze, holdLaunches: freeze.holdLaunches ?? false } as LandingFreeze;
}

/** Interpret a validated, expiry-aware read without reading the freeze file twice. */
export function landingFreezeState(freeze: LandingFreeze | null): 'on' | 'off' {
  return freeze === null ? 'off' : 'on';
}

/** How long a freeze lasts when the person who sets it names no end (graphs/policies/landing-freeze.yaml). */
export function landingFreezeDefaultMin(): number {
  const min = (parse(readFileSync(join(policiesDir(), 'landing-freeze.yaml'), 'utf8')) as { default_min?: unknown }).default_min;
  if (typeof min !== 'number' || !(min > 0)) throw new Error('landing-freeze.yaml: default_min must be a positive number');
  return min;
}

export function enableLandingFreeze(opts: { reason?: string; until?: string; by?: string; holdLaunches?: boolean }, root = effectiveInstanceRoot(), now = new Date()): LandingFreeze {
  const until = opts.until ?? new Date(now.getTime() + landingFreezeDefaultMin() * 60_000).toISOString();
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(until) || !Number.isFinite(Date.parse(until)) || Date.parse(until) <= now.getTime()) {
    throw new Error('--until must be a future ISO timestamp with timezone');
  }
  const freeze: LandingFreeze = { reason: opts.reason?.trim() || 'operator freeze', startedAt: now.toISOString(), until: new Date(until).toISOString(), by: opts.by?.trim() || process.env.ELANOUS_TRACK || process.env.USER || 'cli', holdLaunches: opts.holdLaunches ?? false };
  const path = landingFreezePath(root);
  mkdirSync(root, { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(freeze, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
  return freeze;
}

export function disableLandingFreeze(root = effectiveInstanceRoot()): void {
  rmSync(landingFreezePath(root), { force: true });
}

/** In-flight merge markers: a merger writes its marker «before» reading the freeze file, and `freeze on` writes the
 *  freeze file «before» counting markers — so either the merger sees the freeze or the freeze waits for the merger. */
function mergesDir(root: string): string { return join(root, 'landing-merges'); }

export interface LandingMergeGuard { frozen: LandingFreeze | null; end: () => void }

/** Mark both authorities before reading either freeze: the host and the child each drain their own in-flight merges. */
export function beginLandingMerge(root = effectiveInstanceRoot(), now = new Date(), prodFreezeRoot = prodInstanceRoot(), forceReason?: string): LandingMergeGuard {
  const markers: string[] = [];
  const end = () => { for (const marker of markers) rmSync(marker, { force: true }); };
  try {
    for (const authority of new Set([prodFreezeRoot, root])) {
      const dir = mergesDir(authority);
      mkdirSync(dir, { recursive: true });
      const marker = join(dir, `${process.pid}-${randomUUID()}.json`);
      markers.push(marker);
      writeFileSync(marker, `${JSON.stringify({ pid: process.pid, startedAt: now.toISOString() })}\n`, { mode: 0o600 });
    }
  } catch (error) { end(); throw error; }
  let frozen: LandingFreeze | null;
  try { frozen = readLandingFreeze(prodFreezeRoot, now) ?? (root === prodFreezeRoot ? null : readLandingFreeze(root, now)); }
  catch (error) { end(); throw error; }
  if (frozen && !forceReason?.trim()) { end(); return { frozen, end: () => {} }; }
  return { frozen: null, end };
}

/** Live in-flight merges; markers of dead processes are removed. */
export function inFlightLandingMerges(root = effectiveInstanceRoot()): number {
  const dir = mergesDir(root);
  let names: string[];
  try { names = readdirSync(dir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error; }
  let live = 0;
  for (const name of names) {
    const pid = Number(name.split('-')[0]);
    let alive = false;
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); alive = true; } catch (error) { alive = (error as NodeJS.ErrnoException).code === 'EPERM'; }
    }
    if (alive) live++; else rmSync(join(dir, name), { force: true });
  }
  return live;
}

/** `freeze on` completes only after merges that passed their freeze check have finished (or the wait runs out). */
export async function awaitLandingMergesDrained(
  root = effectiveInstanceRoot(),
  opts: { timeoutMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ drained: boolean; pending: number }> {
  const timeoutMs = opts.timeoutMs ?? 600_000, pollMs = opts.pollMs ?? 1_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pending = inFlightLandingMerges(root);
    if (pending === 0) return { drained: true, pending: 0 };
    if (Date.now() >= deadline) return { drained: false, pending };
    await sleep(pollMs);
  }
}

/** Thrown where a release run stops for a freeze, so the scheduled `--if-ready` path can defer instead of failing. */
export class LandingFrozenError extends Error {
  constructor(readonly freeze: LandingFreeze) { super(landingFreezeMessage(freeze)); this.name = 'LandingFrozenError'; }
}

const FREEZE_MESSAGE_HEAD = '동결 중 · ';

/** True when a node's recorded output or error is the freeze refusal written by {@link landingFreezeMessage}. */
export function isLandingFreezeRefusal(text: string): boolean { return text.includes(FREEZE_MESSAGE_HEAD); }

export function landingFreezeMessage(freeze: LandingFreeze): string {
  return `${FREEZE_MESSAGE_HEAD}${freeze.reason} · 끝 시각 ${freeze.until ?? '미지정'}`;
}
