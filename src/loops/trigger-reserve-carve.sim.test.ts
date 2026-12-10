// TRIGGER-RESERVE-CARVE (OP 11:0x KST · HQ load 60–70): the supervisor reserve is carved INSIDE hq_max — never added on top.
// Scene with independent literals: hq_max 6 · reserve 2 · a burst of short ordinary triggers (hand-converge · hand-tab-health ·
// cron backups — the 10:52 KST dump: 11 live, all < 10 min) arrives with the supervisors. Done-when: total open ≤ hq_max at every
// admission · ordinary ≤ hq_max − 2 · a supervisor always gets a slot while ordinary runs fill their share · `additive` keeps
// the #44519 meaning (total may reach hq_max + slots).
import { expect, test } from 'bun:test';
import { admitLaunch, parseRunTimeoutPolicy, type RunTimeoutPolicy, type SlotHolder } from './trigger-launch.js';

const SUPS = ['sim-gate-desk', 'sim-review-loop', 'sim-bottleneck-doctor'];
const carve = (slots: number): Pick<RunTimeoutPolicy, 'hqMax' | 'reserve'> =>
  ({ hqMax: 6, reserve: { slots, graphs: SUPS, lagMin: 20, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'carve' } });

/** Offer `arrivals` in order; admitted ones become live holders. Returns the holders and the max total seen. */
function burst(policy: Pick<RunTimeoutPolicy, 'hqMax' | 'reserve'>, arrivals: string[]): { holders: SlotHolder[]; maxTotal: number; deferred: string[] } {
  const holders: SlotHolder[] = []; const deferred: string[] = []; const totals: number[] = [];
  for (const g of arrivals) {
    if (admitLaunch(policy, g, holders).ok) holders.push({ graphId: g, live: true }); else deferred.push(g);
    totals.push(holders.length);
  }
  return { holders, maxTotal: Math.max(...totals, holders.length), deferred };
}

test('a burst of 10 short ordinary runs fills only hq_max − reserve · the supervisors still launch · total never above hq_max', () => {
  const ordinary = Array.from({ length: 10 }, (_, i) => `cron-short-${i}`);
  const r = burst(carve(2), [...ordinary, ...SUPS]);
  expect(r.maxTotal).toBeLessThanOrEqual(6);
  expect(r.holders.filter(h => !SUPS.includes(h.graphId)).length).toBe(4);
  expect(r.holders.filter(h => SUPS.includes(h.graphId)).map(h => h.graphId)).toEqual(['sim-gate-desk', 'sim-review-loop']);
  expect(r.deferred).toContain('sim-bottleneck-doctor'); // the pool is full (6) — no slot above hq_max
});

test('supervisors may use free ordinary room, and ordinary runs then wait for the cap (never above hq_max)', () => {
  const r = burst(carve(2), [...SUPS, 'sim-gate-desk-2', 'cron-a', 'cron-b', 'cron-c']);
  expect(r.maxTotal).toBeLessThanOrEqual(6);
  expect(r.holders.map(h => h.graphId)).toEqual([...SUPS, 'sim-gate-desk-2', 'cron-a', 'cron-b']);
  expect(r.deferred).toEqual(['cron-c']);
});

test('additive keeps the #44519 meaning: total may reach hq_max + slots', () => {
  const additive = { hqMax: 6, reserve: { ...carve(2).reserve!, mode: 'additive' as const } };
  const r = burst(additive, [...Array.from({ length: 10 }, (_, i) => `cron-short-${i}`), ...SUPS]);
  expect(r.maxTotal).toBe(8);
});

test('mode is read from the pack · default carve · an unknown mode is refused', () => {
  const base = 'version: 1\nrun_timeout: { default_sec: 300, lag_warn_sec: 120, defer_sec: 30 }\n';
  const block = (extra: string) => `${base}run_concurrency: { hq_max: 6, supervisor_reserve: { slots: 2, graphs: [a], lag_min: 20, shed_max: 2, card_to: X${extra} } }\n`;
  expect(parseRunTimeoutPolicy(block('')).reserve!.mode).toBe('carve');
  expect(parseRunTimeoutPolicy(block(', mode: additive')).reserve!.mode).toBe('additive');
  expect(() => parseRunTimeoutPolicy(block(', mode: stack'))).toThrow('supervisor_reserve.mode must be carve | additive');
});
