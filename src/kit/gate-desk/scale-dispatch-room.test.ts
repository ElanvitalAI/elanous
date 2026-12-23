import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as runner from '../../instance/spawn-elanous.js';
import * as slots from '../stage-slots/live.js';
import * as resourceFacts from '../resource-facts/index.js';
import { parseCapLedger, type RequestRow } from './capacity.js';
import { submit } from './index.js';
import { capacityLedgerPath, deskRoot, liveDeskStore, liveDispatch, liveScaleTick, loadJobKinds } from './live.js';

// 출처: #44003 — one minute in ms; the desk's hysteresis / cooldown clocks are minute-based
const minute = 60_000;
const now = Date.UTC(2026, 11, 7, 18);
const queuedAt = now - 11 * minute; // Beyond the shipped 10-minute pregate target.
const host = 'sim-pregate-host';

/** One isolated desk: a guardian room row of `freeSlots` on one leased host, a stage-slots `test` cap (null = no snapshot). */
function scene(o: { freeSlots: number; cap: number | null }, body: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'desk-scale-room-'));
  // #49652 requires a measured host even for leased room. This capacity-only
  // replay keeps it outside the dispatch registry so no external runner starts.
  const snapshot = resourceFacts.resourceFacts({ ledgerPath: join(root, 'resource-ledger.jsonl'), fresh: true });
  const facts = spyOn(resourceFacts, 'resourceFacts').mockReturnValue({ ...snapshot, hosts: [{
    host, roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy',
    // 942e596151 applies host slot caps to leases; pin this simulated host's eight-slot pool.
    priority: 0, ncpu: null, note: null, source: 'default', guardian: { capacity: { slots: 8 } },
  }] });
  const laneHosts = spyOn(slots, 'liveLaneHosts').mockReturnValue([]);
  const testSlots = spyOn(slots, 'liveTestSlots').mockReturnValue(o.cap === null ? null : { cap: o.cap, hostOrder: [host], why: 'fixture' });
  const launch = spyOn(runner, 'spawnElanous').mockImplementation(() => { throw new Error('unexpected launch in simulation'); });
  try {
    mkdirSync(deskRoot(root), { recursive: true });
    writeFileSync(capacityLedgerPath(root), JSON.stringify({
      v: 1, id: 'sim-room', type: 'room', at: new Date(queuedAt).toISOString(), by: 'GUARDIAN', why: 'fixture',
      lanes: { pregate: [{ host, slots: 8, freeSlots: o.freeSlots, leaseId: 'sim-lease', grantedAt: new Date(queuedAt).toISOString(), expiresAt: null }] },
    }) + '\n');
    body(root);
    expect(launch).not.toHaveBeenCalled();
  } finally {
    launch.mockRestore();
    testSlots.mockRestore();
    laneHosts.mockRestore();
    facts.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}

/** One running pregate on the leased host + 12 queued past the target → one wave of 12 queued jobs before the phase limit. */
function overTarget(root: string): void {
  const store = liveDeskStore(root);
  const kinds = loadJobKinds();
  const submitPregate = (pr: number, at: number) => submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: String(pr), head: 'a'.repeat(40) } }, at);
  const active = submitPregate(1, now).job;
  store.write({ ...active, status: 'running', host, startedAt: new Date(now).toISOString() });
  for (let pr = 2; pr <= 13; pr++) submitPregate(pr, queuedAt);
}

/** First tick starts the hysteresis clock; dispatch then scale run three minutes later (past scale_up_after_min). */
function tickPastHysteresis(root: string) {
  expect(liveScaleTick(root, { nowMs: now }).requested).toEqual([]);
  const next = now + 3 * minute;
  const dispatch = liveDispatch(root, next);
  expect(dispatch.launched).toEqual([]);
  const scale = liveScaleTick(root, { nowMs: next });
  const lane = scale.lanes.find((l) => l.lane === 'pregate');
  expect(lane?.room).toBe(dispatch.room.pregate);
  const requests = parseCapLedger(readFileSync(capacityLedgerPath(root), 'utf8')).filter((r): r is RequestRow => r.type === 'request');
  return { dispatch, lane, requests, next };
}

test('cap binds (8 free host slots · test cap 1): over target, yet no scale-up row — the cap is signalled instead', () => {
  scene({ freeSlots: 8, cap: 1 }, (root) => { // 출처: #44003 self-review MUST scene — free 8 · cap 1
    overTarget(root);
    const { dispatch, lane, requests } = tickPastHysteresis(root);
    expect(dispatch.room.pregate).toBe(0);
    expect(dispatch.queued['pregate-light']?.count).toBe(12);
    expect(lane).toMatchObject({ over: true, capBound: true, room: 0 });
    expect(lane?.action).toContain('cap-bound');
    expect(requests).toEqual([]);
  });
});

test('hosts short (host full · test cap 3): a scale-up row, sized to what the cap can still feed', () => {
  scene({ freeSlots: 1, cap: 3 }, (root) => { // 출처: #44003 — host full, cap room 3 − 1 in flight = 2
    overTarget(root);
    const { dispatch, lane, requests, next } = tickPastHysteresis(root);
    expect(dispatch.room.pregate).toBe(0);
    expect(lane).toMatchObject({ over: true, capBound: false, room: 0 });
    expect(requests).toHaveLength(1);
    // overdue · step max 4 · cap room 3 − 1 in flight = 2 over host room 0 → +2, never the +4 the cap could not use
    expect(requests[0]).toMatchObject({ kind: 'scale-up', lane: 'pregate', slots: 2, at: new Date(next).toISOString(), reason: { queued: 12, running: 1, room: 0, needSlots: 8 } });
  });
});

test('no stage-slots snapshot → cap null → the scale room is the host room again', () => {
  scene({ freeSlots: 8, cap: null }, (root) => {
    overTarget(root);
    const report = liveScaleTick(root, { nowMs: now });
    const lane = report.lanes.find((l) => l.lane === 'pregate');
    expect(lane?.room).toBe(7); // 8 free less the one running pregate
    expect(lane?.capBound).toBeUndefined();
    // GATE-DESK-TICK-SUBTHREAD-TIMEOUT: the tick names its steps in last-scale.json (an over-budget tick shows which one was slow)
    expect(Object.keys(report.budget.phasesSec ?? {}).sort()).toEqual(['jobs', 'plan', 'room']);
    const written = JSON.parse(readFileSync(join(deskRoot(root), 'last-scale.json'), 'utf8')) as typeof report;
    expect(written.budget.phasesSec).toEqual(report.budget.phasesSec);
  });
});

test('a running job whose runner pid is dead holds no slot in scale, as after dispatch reaps it', () => {
  scene({ freeSlots: 8, cap: null }, (root) => {
    const store = liveDeskStore(root);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'TC', params: { pr: '1', head: 'b'.repeat(40) } }, now).job;
    const deadPid = Bun.spawnSync(['true']).pid;
    store.write({ ...job, status: 'running', host, startedAt: new Date(now).toISOString(), runner: { host: hostname(), pid: deadPid } });
    const scaleRoom = liveScaleTick(root, { nowMs: now }).lanes.find((l) => l.lane === 'pregate')?.room;
    const dispatch = liveDispatch(root, now);
    expect(dispatch.reaped.map((r) => r.key)).toEqual([job.key]);
    expect(scaleRoom).toBe(dispatch.room.pregate);
    expect(scaleRoom).toBe(8);
  });
});
