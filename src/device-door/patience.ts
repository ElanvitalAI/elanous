// A guest's unanswered question: this rule is separate from ordinary approvals.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import type { Device, DeviceList } from './device-list.js';
import type { DoorSources } from './door.js';
import { answerable, type RawAsk, type RawWork } from './what-it-sees.js';

const REMIND = 45_000, SECOND = 120_000, EXPIRE = 300_000; // not-policy: guest question deadlines
export const GUEST_BUSY = 'The helpers are busy right now. Please try again later.';

/** A completed timeout is durable in the graph's own atomic decision record, not a second ledger. */
export function guestTimeoutRecorded(root: string, seats: readonly { graphId: string; runId: string }[]): boolean {
  for (const seat of seats) {
    if (!/^[\w-]+$/u.test(seat.graphId) || !/^[\w-]+$/u.test(seat.runId)) continue;
    const dir = join(root, 'graph-runs', seat.graphId);
    let names: string[];
    try { names = readdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    for (const name of names) {
      if (!name.startsWith(`${seat.runId}.`) || !/^json\.\d+\.decision\.json$/u.test(name.slice(seat.runId.length + 1))) continue;
      const record = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { decision?: unknown; decidedBy?: unknown };
      if (record.decision === 'rejected' && record.decidedBy === 'device:guest-timeout') return true;
    }
  }
  return false;
}

async function refuseWithDeadline(sources: DoorSources, ask: RawAsk) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => sources.answer(ask, false, 'guest-timeout')),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('guest timeout decision did not complete')), 2_000); }), // wait-reason: one unavailable decision must not hold other guest questions
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export function guestPatience() {
  const done = new Map<string, { first?: string; second?: string }>();
  return async (o: { asks: readonly RawAsk[]; work: readonly RawWork[]; connected: readonly Device[]; devices: DeviceList; sources: DoorSources; now: number }) => {
    const remind = new Set<string>(), expired = new Set<string>(), expiredQuestions = new Set<string>();
    if (o.sources.invite?.()) {
      const guestWork = new Set(o.devices.list().flatMap(({ id }) => { const device = o.devices.get(id); return device?.shared ? (device.says ?? []).map(([, work]) => work) : []; }));
      const open = o.asks.filter((ask) => ask.work && guestWork.has(ask.work));
      const keys = new Set(open.map((ask) => `${ask.key}/${ask.as}`));
      for (const key of done.keys()) if (!keys.has(key)) done.delete(key);
      for (const ask of open) {
        const at = Date.parse(ask.as.slice(ask.as.indexOf('@') + 1));
        if (!Number.isFinite(at) || o.now < at) continue;
        const key = `${ask.key}/${ask.as}`, state = done.get(key) ?? {}, possible = o.connected.filter((device) => !device.outside && !device.shared && answerable(ask, device));
        if (o.now - at >= EXPIRE) {
          // The normal approval door claims the exact visit atomically; a person's answer wins if it already claimed it.
          try {
            if (ask.can.includes('no') && await refuseWithDeadline(o.sources, ask) === 'done') { expired.add(ask.work!); expiredQuestions.add(key); }
          } catch (error) { debug.log('device-door', 'guest-timeout-failed', { error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); }
          continue;
        }
        if (o.now - at >= REMIND && !state.first && possible[0]) { state.first = possible[0].id; remind.add(state.first); }
        if (o.now - at >= SECOND && state.first && !state.second) {
          const other = possible.find((device) => device.id !== state.first);
          if (other) { state.second = other.id; remind.add(other.id); }
        }
        done.set(key, state);
      }
    } else done.clear();
    return { remind, work: o.work.map((w) => expired.has(w.id) ? { ...w, status: 'failed' as const, why: GUEST_BUSY } : w), asks: o.asks.filter((a) => !expiredQuestions.has(`${a.key}/${a.as}`)) };
  };
}
