/** Local, short-lived observation of a stop waiting behind a running turn and its queue. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function path(root: string, seat: string): string {
  if (!/^[a-z0-9_-]+$/i.test(seat)) throw new Error('invalid seat');
  return join(root, 'turn-holds', `${seat.toUpperCase()}.json`);
}
export function writeTurnHold(root: string, seat: string, hold: { sinceMs: number; observedMs: number } | null): void {
  const file = path(root, seat);
  if (!hold) { rmSync(file, { force: true }); return; }
  mkdirSync(join(root, 'turn-holds'), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(hold));
  renameSync(tmp, file);
}
/** Reuse a caller's existing heartbeat; request observations are immediate. */
export function createTurnHoldObserver(sample: () => void, now: () => number = Date.now) {
  let last: number | null = null;
  return {
    sampleNow() { last = now(); sample(); },
    tick() {
      const at = now();
      // source: #64740 — retain the original observation cadence.
      if (last !== null && at >= last && at - last < 5_000) return;
      last = at;
      sample();
    },
  };
}
export function readTurnHold(root: string, seat: string, nowMs: number): { turnHeldSource: 'queue'; turnHeldSinceMs: number } | null {
  try {
    const hold = JSON.parse(readFileSync(path(root, seat), 'utf8'));
    if (!Number.isFinite(hold.sinceMs) || !Number.isFinite(hold.observedMs) || hold.sinceMs > hold.observedMs || hold.observedMs > nowMs || nowMs - hold.observedMs > 30_000) return null;
    return { turnHeldSource: 'queue', turnHeldSinceMs: hold.sinceMs };
  } catch { return null; }
}
