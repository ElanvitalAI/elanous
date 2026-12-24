/**
 * JUDGE-SCALE-OUTSIDE-TICK — the judge's leased evidence runs go on outside its tick.
 *
 * S: 12-23 09:34–09:44 KST — the judge had signed and reported, but its tick stayed open for ten more minutes while four evidence runs
 *    on other hosts finished. No new tick could start, so cells whose proof was complete waited.
 * A: the dispatch node starts one short process (`eln loop scale-pass <agent>`) and ends. That process takes a lock of its own and runs the same
 *    dispatch as before: the same leases, limits, receipts and `last-scale.json`. SQLite frees the lock when a process dies.
 * 세 얼굴: 관측 = `<home>/scale-run/last-tick.json`, shown by the next tick's dispatch node / 판단 근거 = agent.yaml `scale_outside_tick` /
 *          수복과 인계 = a pass that is still running or died changes nothing: the next tick starts one, which reaps the old leases.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readHeldTick, runLockedTick, type TickHolder, type TickSkip } from '../../kit/tick-lock/locked-tick.js';

export interface ScalePassReport { readonly at: string; readonly leased?: number; readonly line?: string; readonly error?: string }
export interface ScaleHandOff {
  /** A pass was started now · false = the one before is still working, or was started and has not taken its lock yet. */
  readonly started: boolean;
  readonly running?: TickHolder;
  /** No queue and no open lease: the node ran only to tell `last`. */
  readonly idle?: true;
  /** The newest finished pass, told by one tick only · null = nothing new. */
  readonly last: ScalePassReport | null;
}

const homeOf = (agentHome: string): string => join(agentHome, 'scale-run');
const readJson = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; } };
const startFile = (home: string): string => join(home, 'starting.json');

/** The newest finished pass that no tick has told yet. The ready node lets the dispatch node run for it, also when the queue is empty. */
export function untoldScalePass(agentHome: string): ScalePassReport | null {
  const home = homeOf(agentHome), last = readJson<ScalePassReport>(join(home, 'last-tick.json'));
  return last && readJson<{ at: string }>(join(home, 'shown.json'))?.at !== last.at ? last : null;
}

/** One start at a time: the reservation stands from here until the pass has its lock, or until `startWaitMs` when it never came up. */
function reserveStart(home: string, startWaitMs: number, nowMs: number): boolean {
  const file = startFile(home), at = Date.parse(readJson<{ at: string }>(file)?.at ?? '');
  if (nowMs - at < startWaitMs) return false;
  if (existsSync(file)) rmSync(file, { force: true });
  try { writeFileSync(file, JSON.stringify({ at: new Date(nowMs).toISOString() }), { flag: 'wx' }); return true; } catch { return false; }
}

/** The tick's side: start a pass unless one is working or coming up, and tell once what the pass before it did. `start` null = nothing to do. */
export function handOffScale(agentHome: string, start: (() => void) | null, startWaitMs: number, nowMs = Date.now()): ScaleHandOff {
  const home = homeOf(agentHome);
  mkdirSync(home, { recursive: true });
  // The reservation is made before the lock is read: a pass drops it only after it holds the lock.
  const reserved = start !== null && reserveStart(home, startWaitMs, nowMs), running = readHeldTick(home, nowMs);
  if (reserved && running) rmSync(startFile(home), { force: true });
  const started = reserved && !running;
  if (started) start?.();
  const last = untoldScalePass(agentHome);
  if (last) writeFileSync(join(home, 'shown.json'), JSON.stringify({ at: last.at }));
  return { started, ...(running ? { running } : {}), ...(start ? {} : { idle: true as const }), last };
}

/** The pass's side: one dispatch from lease to receipt. A second pass is refused by the lock. */
export function runScalePass(agentHome: string, dispatch: () => Promise<{ leased: number; line: string | null }>): Promise<ScalePassReport | TickSkip> {
  return runLockedTick<ScalePassReport>(homeOf(agentHome), async () => {
    rmSync(startFile(homeOf(agentHome)), { force: true });
    try { const { leased, line } = await dispatch(); return { at: new Date().toISOString(), leased, line: line ?? (leased === 0 ? 'nothing to start' : 'scale status unknown') }; }
    catch (e) { return { at: new Date().toISOString(), error: String(e) }; }
  });
}

/** What the dispatch node reports for a hand-off: the act is the leases of the finished pass that this tick tells. */
export function scaleHandOffResult(agentId: string, h: ScaleHandOff): { summary: ScaleHandOff; acted: boolean; text: string } {
  const now = h.started ? 'started' : h.running ? `still running (pid ${h.running.pid}, ${h.running.ageSec}s)` : h.idle ? 'not needed' : 'coming up';
  const before = h.last ? ` · pass of ${h.last.at}: ${h.last.error !== undefined ? `error: ${h.last.error}` : `${h.last.line ?? (h.last.leased === 0 ? 'nothing to start' : 'scale status unknown')} · leased ${h.last.leased ?? 'unknown'}`}` : '';
  return { summary: h, acted: (h.last?.leased ?? 0) > 0, text: `${agentId} scale pass ${now}${before}` };
}
