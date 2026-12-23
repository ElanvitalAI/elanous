import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLockedTick } from '../tick-lock/locked-tick.js';
import { loadMandate, type CeoTickRow } from './index.js';
import { liveFacts, runCeoTick } from './live.js';
import { verifyRevivals, type ReviveRow } from './revival.js';

// ORGAN-RUNNING-NOT-DOWN: 12-22 16:46:32 RUN-DOCTOR began a 137 s tick; at 16:46:59 OP wrote it down as dead again and sent a P0.
const MIN = 60_000; // 출처: #50611 — milliseconds per minute
async function scene(heldMin: number | null, look: (o: { root: string; nowMs: number }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'running-')); const nowMs = Date.now();
  const home = join(root, 'loop-agents/run-doctor'); mkdirSync(home, { recursive: true });
  const file = join(home, 'last-tick.json'); const last = nowMs - 17 * MIN;
  writeFileSync(file, JSON.stringify({ at: new Date(last).toISOString() })); utimesSync(file, last / 1000, last / 1000);
  try {
    if (heldMin === null) await look({ root, nowMs });
    else await runLockedTick(home, async () => { await look({ root, nowMs }); return { at: new Date(nowMs).toISOString() }; }, () => new Date(nowMs - heldMin * MIN));
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const m = loadMandate();
const only = { ...m, revival: { ...m.revival, roll_call: ['RUN-DOCTOR'] }, inputs: { ...m.inputs, elan_reports: { ...m.inputs.elan_reports!, elans: { 'RUN-DOCTOR': 'run-doctor/last-tick.json' } } } };
const ports = { loadPerCpu: () => 0, fedKpi: () => ({ landedPerHour: 50, aux: { greens: 50 } }) };
const tick = (o: { root: string; nowMs: number }, spawns: string[]) => runCeoTick({ ...o, version: '0.4.24', mandate: only, mapAudit: {}, ports,
  door: () => ({ rc: 0, out: '' }), detach: a => { spawns.push(a.join(' ')); return { rc: 0, pid: 1, out: '' }; } });

test('a recovered null-rc revival does not fail the next organ revival', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revival-history-'));
  const now = Date.now();
  const addresses = ['RUN-DOCTOR', 'TRAIN-MANAGER'] as const;
  const mandate = { ...m, revival: { ...m.revival, roll_call: addresses }, inputs: { ...m.inputs, elan_reports: { ...m.inputs.elan_reports!, elans: Object.fromEntries(addresses.map(a => [a, m.inputs.elan_reports!.elans![a]!])) } } };
  const report = (address: typeof addresses[number], at: number) => {
    const p = join(root, 'loop-agents', mandate.inputs.elan_reports.elans[address]!);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, JSON.stringify({ at: new Date(at).toISOString() }));
    utimesSync(p, at / 1000, at / 1000);
  };
  const acts: string[] = [];
  const run = (nowMs: number) => runCeoTick({ root, nowMs, version: 'sim', mandate, mapAudit: {}, ports,
    revivalProbe: () => ({ timeoutSec: 600, cadenceMin: 5, alive: null }), door: () => ({ rc: 0, out: '' }), // 출처: #51968 회귀 fixture — 검증 기한 전 두 틱
    detach: (_argv, context) => { acts.push(context.address); return { rc: context.address === addresses[0] ? null : 0, out: '' }; } });
  try {
    for (const f of m.inputs.guardian_diagnosis!.files ?? []) {
      const p = join(root, f); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, '{}');
    }
    report(addresses[0], now - 60 * MIN); report(addresses[1], now);
    const first = await run(now);
    expect(first.reviveRows?.find(r => r.address === addresses[0])).toMatchObject({ verify: 'open', rc: null });
    expect(first.rc).toBeNull();
    report(addresses[0], now + MIN); report(addresses[1], now - 60 * MIN);
    const second = await run(now + 2 * MIN);
    expect(second.reviveRows?.find(r => r.address === addresses[0])).toMatchObject({ verify: 'revived', rc: null });
    expect(second.reviveRows?.find(r => r.address === addresses[1])).toMatchObject({ verify: 'open', rc: 0 });
    expect(acts).toEqual([...addresses]);
    expect(second.rc).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an organ in the middle of its tick is not down: no deviation, no revive', () => scene(0.5, async o => {
  const spawns: string[] = [];
  const row = await tick(o, spawns);
  expect(row.deviations.filter(d => d.symptom === 'elans-down')).toEqual([]);
  expect(spawns).toEqual([]);
}));

test('a first tick in progress without a report is observed and not down', () => scene(0.5, async o => {
  unlinkSync(join(o.root, 'loop-agents/run-doctor/last-tick.json'));
  const spawns: string[] = [];
  const row = await tick(o, spawns);
  expect(row.observe.missing).not.toContain('elan_reports');
  expect(row.deviations.filter(d => d.symptom === 'elans-down' || d.symptom === 'elan-report-missing')).toEqual([]);
  expect(spawns).toEqual([]);
}));

test('the same stale tick file with nobody holding the lock is down', () => scene(null, async o => {
  expect((await tick(o, [])).deviations.map(d => d.key)).toContain('elans-down:RUN-DOCTOR');
}));

test('a tick held far past its run timeout is still down', () => scene(24 * 60, async o => {
  expect(liveFacts(o.root, only, o.nowMs, ports).elans[0]?.running).toBeUndefined();
  expect((await tick(o, [])).deviations.map(d => d.key)).toContain('elans-down:RUN-DOCTOR');
}));

test('a revive past its check time fails when nobody holds the lock, and waits while the organ works', () => scene(null, async o => {
  const home = join(o.root, 'loop-agents/run-doctor'), later = o.nowMs + 6 * 60 * MIN, acts: string[] = [];
  const revive: ReviveRow = { address: 'RUN-DOCTOR', argv: ['loop'], pid: null, revived_at: new Date(o.nowMs).toISOString(), tick_file: join(home, 'last-tick.json'),
    tick_at_before: null, down_since: new Date(o.nowMs).toISOString(), deadline: o.nowMs + MIN, attempts: 1, failures: 0, verify: 'open' }; // 출처: #50611 — revival fixture state
  const look = (nowMs: number, row = revive) => verifyRevivals({ root: o.root, nowMs, m: only, prev: [{ reviveRows: [row] } as unknown as CeoTickRow], row: {} as CeoTickRow,
    door: a => { acts.push(a.join(' ')); return { rc: 0, out: '' }; }, audit: {} });
  expect((await look(later)).reviveRows[0]).toMatchObject({ verify: 'failed', failures: 1 });
  expect(acts).toHaveLength(1);
  acts.length = 0;
  await runLockedTick(home, async () => {
    expect((await look(later)).reviveRows[0]).toEqual(revive);
    const late = await look(later, { ...revive, verify: 'failed', failures: 1 }); // the second check would have been the P0 card
    expect([late.cards, acts]).toEqual([[], []]);
    return { at: new Date(o.nowMs - 17 * MIN).toISOString() };
  }, () => new Date(later - MIN / 2));
}));
