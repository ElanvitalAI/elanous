// FLEET-BATCH-SLOT-WAIT-REMEASURE (0.4.12 P0) — replay of 12-11 07:59 on minim5: 12 goals reach an 18-core host whose load1 is
// still 16 because the previous batch's capsules just ended. The repo policy's gate reserve (4 cores) leaves 18 − 4 − 16 < 1 CPU
// slot. The old one-shot measure refused all 12 «no slot»; the batch now waits, re-measures as the load falls to 11 (3 slots),
// starts 3 lanes, and those runners carry the other 9. Each running capsule adds ~6.5 load (12-11 measurement: 6 capsules → load
// 41 on minim5), so the host never shows more room while they run.
// Done when: the replay with the repo policy ends 12 done with at most 3 at once and no refusal · the same replay without
// slot_wait (the old behaviour) refuses all 12 «no-slot» · a host that never frees room ends every goal «slot-timeout».
import { loadFleetBatchPolicy, runFleetBatch, type BatchHost, type FleetBatchPolicy, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

// 출처: 12-11 07:59 minim5 incident — 18 cores · load1 16 at batch start · 11 a minute later · ~6.5 load per running capsule
const CORES = 18;
const LOAD_AT_START = 16;
const LOAD_AFTER = 11;
const LOAD_PER_CAPSULE = 6.5;
const GOALS = 12;
// a capsule outlives several re-measure ticks (400 polls), as a real one (tens of minutes) outlives the 60 s tick
const COLLECTS = 400;

export interface SlotWaitReplay { readonly states: readonly string[]; readonly refusals: readonly (string | undefined)[]; readonly peak: number; readonly spawned: number; readonly remeasures: number }

export async function replaySlotWait(policy: FleetBatchPolicy, opts: { readonly neverFrees?: boolean } = {}): Promise<SlotWaitReplay> {
  let t = Date.parse('2026-12-10T22:59:00Z');
  let running = 0; let peak = 0; let spawned = 0; let remeasures = 0; let seq = 0;
  const ticks = new Map<string, number>();
  // 출처: minim5 64 GiB · ~48 GiB available at 07:59 (RAM never the limit in this incident — CPU was)
  const host = (load1: number): BatchHost => ({ hostname: 'minim5', totalRamMb: 65536, freeRamMb: 49152, cpus: CORES, load1 });
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn() {
      const id = `w${++seq}`; ticks.set(id, COLLECTS); spawned += 1; running += 1; peak = Math.max(peak, running);
      return { ok: true, workerId: id, driver: 'child-harness', selection: null };
    },
    async collect(id) {
      const left = (ticks.get(id) ?? 1) - 1; ticks.set(id, left);
      if (left > 0) return { workerId: id, state: 'working', final: false, result: null, tail: 'working', cleanup: null };
      running -= 1;
      return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } };
    },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  const r = await runFleetBatch({
    goals: Array.from({ length: GOALS }, (_, i) => ({ id: `g${i + 1}`, goal: `goal ${i + 1}` })), kind: 'child-harness', fleet, policy,
    host: host(LOAD_AT_START), hqHost: null,
    remeasureHost: () => { remeasures += 1; return host((opts.neverFrees ? LOAD_AT_START : LOAD_AFTER) + LOAD_PER_CAPSULE * running); },
    now: () => t, sleep: async (ms) => { t += ms; },
  });
  return { states: r.envelopes.map((e) => e.state), refusals: r.envelopes.map((e) => e.refusal), peak, spawned, remeasures };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-SLOT-WAIT-REMEASURE',
  title: 'A batch that finds no CPU slot waits and re-measures instead of refusing every goal (12-11 07:59 minim5 replay)',
  async run(ctx) {
    const policy = loadFleetBatchPolicy();
    if (!policy.slotWait) return { ok: false, reason: 'worker-fleet.yaml batch.slot_wait missing', diff: JSON.stringify(policy) };
    const now = await replaySlotWait(policy);
    const { slotWait: _drop, ...oneShot } = policy;
    const old = await replaySlotWait(oneShot);
    const starved = await replaySlotWait(policy, { neverFrees: true });
    ctx.recorder.event('fleet.batch.slot-wait', { now, old, starved });
    const okNow = now.states.every((s) => s === 'done') && now.spawned === GOALS && now.peak === 3;
    const okOld = old.states.every((s) => s === 'refused') && old.refusals.every((r) => r === 'no-slot') && old.spawned === 0;
    const okStarved = starved.states.every((s) => s === 'refused') && starved.refusals.every((r) => r === 'slot-timeout') && starved.spawned === 0;
    if (!okNow || !okOld || !okStarved) return { ok: false, reason: 'slot wait does not replace the one-shot refusal', diff: JSON.stringify({ now, old, starved }) };
    return { ok: true };
  },
}];
