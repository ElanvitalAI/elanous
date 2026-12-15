// CHILD-HARNESS-PARALLEL-BATCH — unit tests. Expected values are independent literals (rule 11), not product constants.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaySlotWait } from '../ux-sim/sim-world/fleet/fleet-batch-slot-wait-remeasure.js';
import { POLICY } from './fixtures/fleet-batch-policy.js';
import { parseFleetBatchPolicy, runFleetBatch, type FleetBatchPolicy, type RunFleetBatchInput } from './fleet-batch.js';

// FLEET-BATCH-SLOT-WAIT-REMEASURE (0.4.12 P0 · 12-11 07:59 minim5 · 09:23 msb1: 12 goals refused at once on a single measure)
test('FLEET-BATCH-SLOT-WAIT-REMEASURE: the repo policy carries slot_wait · a bad block is named', () => {
  const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  expect(parseFleetBatchPolicy(text).policy?.slotWait).toEqual({ maxMin: 20, remeasureSec: 60 }); // 출처: #45220 · graphs/policies/worker-fleet.yaml batch.slot_wait
  const bad = parseFleetBatchPolicy(text.replace(/slot_wait: \{[^}]*\}/, 'slot_wait: { max_min: -1, remeasure_sec: 0 }'));
  expect(bad.errors).toEqual(['batch.slot_wait.max_min: a number ≥ 0 is required', 'batch.slot_wait.remeasure_sec: a positive integer is required']);
});

describe('FLEET-BATCH-SLOT-WAIT-REMEASURE: 0 slots → wait and re-measure', () => {
  // 8 cores (no gate reserve) · load 8 → 0 CPU slots · load 5 → 3
  const WAIT: FleetBatchPolicy = { ...POLICY, slotWait: { maxMin: 20, remeasureSec: 60 } }; // 출처: #45220 · graphs/policies/worker-fleet.yaml batch.slot_wait
  const run = async (policy: FleetBatchPolicy, loads: (call: number) => number, collectsPerGoal = 3, measureMs = 0) => {
    let t = 0; let running = 0; let peak = 0; let spawned = 0; let calls = 0; let seq = 0;
    const order: string[] = [];
    const ticks = new Map<string, number>();
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) { const id = `w${++seq}`; ticks.set(id, collectsPerGoal); spawned += 1; running += 1; peak = Math.max(peak, running); order.push(`${req.goal}@${calls}`); return { ok: true, workerId: id, driver: 'child-harness', selection: null }; },
      async collect(id) {
        const left = ticks.get(id)! - 1; ticks.set(id, left);
        if (left > 0) return { workerId: id, state: 'working', final: false, result: null, tail: 'working', cleanup: null };
        running -= 1;
        return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'ok' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const goals = Array.from({ length: 6 }, (_, i) => ({ id: `g${i + 1}`, goal: `goal ${i + 1}` }));
    const r = await runFleetBatch({ goals, kind: 'child-harness', fleet, policy, hqHost: null,
      host: { hostname: 'm', totalRamMb: 65536, freeRamMb: 65536, cpus: 8, load1: 8 },
      remeasureHost: () => { calls += 1; t += measureMs; return { hostname: 'm', totalRamMb: 65536, freeRamMb: 65536, cpus: 8, load1: loads(calls) }; },
      now: () => t, sleep: async (ms) => { t += ms; } });
    return { r, peak, spawned, calls, order, elapsedMs: t };
  };

  test('without slot_wait (the old one-shot): every goal refused «no-slot», nothing re-measured', async () => {
    const { r, spawned, calls } = await run(POLICY, () => 5);
    expect(r.envelopes.map((e) => [e.state, e.refusal])).toEqual(Array(6).fill(['refused', 'no-slot']));
    expect(spawned).toBe(0);
    expect(calls).toBe(0);
  });

  test('0 → re-measured 3 → exactly 3 start · the other 3 wait and run on the held slots · none refused', async () => {
    const { r, peak, spawned, order } = await run(WAIT, (n) => (n === 1 ? 5 : 8));
    expect(order.slice(0, 3)).toEqual(['goal 1@1', 'goal 2@1', 'goal 3@1']);
    expect(peak).toBe(3);
    expect(spawned).toBe(6);
    expect(r.envelopes.every((e) => e.state === 'done' && e.refusal === undefined)).toBe(true);
  });

  test('the host never frees room → after max_min every goal is refused «slot-timeout» (measures at 1…19 min · none at the 20-min deadline)', async () => {
    const { r, spawned, calls, elapsedMs } = await run(WAIT, () => 8);
    expect(elapsedMs).toBe(1_200_000); // exactly the 20-min deadline
    expect(spawned).toBe(0);
    expect(calls).toBe(19);
    expect(r.envelopes.map((e) => [e.state, e.refusal])).toEqual(Array(6).fill(['refused', 'slot-timeout']));
    expect(r.envelopes[0]!.summary).toStartWith('slot-timeout: no slot on m within 20 min');
  });

  test('a max_min shorter than one tick ends at the deadline — nothing starts after it, even if room appears then', async () => {
    // 0.5 min < 60 s: one sleep of 30 s, then the deadline — a measure that would show room is never taken
    const { r, spawned, calls, elapsedMs } = await run({ ...WAIT, slotWait: { maxMin: 0.5, remeasureSec: 60 } }, () => 5);
    expect(elapsedMs).toBe(30_000); // refused at the 30 s deadline, not after a full 60 s tick
    expect(calls).toBe(0);
    expect(spawned).toBe(0);
    expect(r.envelopes.map((e) => e.refusal)).toEqual(Array(6).fill('slot-timeout'));
  });

  test('a host read that runs across the deadline starts nothing — the room it shows comes too late', async () => {
    // max 2 min · tick 60 s: the measure at 60 s takes 61 s (ends at 121 s > the 120 s deadline) and reads room 3 — nothing may start
    const { r, spawned, calls } = await run({ ...WAIT, slotWait: { maxMin: 2, remeasureSec: 60 } }, () => 5, 3, 61_000);
    expect(calls).toBe(1);
    expect(spawned).toBe(0);
    expect(r.envelopes.map((e) => e.refusal)).toEqual(Array(6).fill('slot-timeout'));
  });

  test('a lane started a tick ago is subtracted from the next measure (load1 lags) — no double start on stale room', async () => {
    // 1st measure 3 free → 3 start · 2nd still reads 3 free (lagging load) → 3 − 3 = 0 more · peak stays 3
    const { peak } = await run(WAIT, (n) => (n <= 2 ? 5 : 8), 400);
    expect(peak).toBe(3);
  });

  test('12-11 07:59 minim5 replay (repo policy): 12 done, 3 at once · old one-shot refuses 12 · starved host ends slot-timeout', async () => {
    const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
    const policy = parseFleetBatchPolicy(text).policy!;
    const now = await replaySlotWait(policy);
    expect(now.states).toEqual(Array(12).fill('done'));
    expect(now.peak).toBe(3);
    const { slotWait: _drop, ...oneShot } = policy;
    expect((await replaySlotWait(oneShot)).refusals).toEqual(Array(12).fill('no-slot'));
    expect((await replaySlotWait(policy, { neverFrees: true })).refusals).toEqual(Array(12).fill('slot-timeout'));
  });
});
