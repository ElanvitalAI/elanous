// GOAL-FAIL-STRUCT-F4B00A0F49D045828A12-1904-PROOF — cell F4B00A0F49D045828A12-1904 (x3 «REVIEW fleet
// unavailable for judge» on a healthy host mix). liveFleetRoom treated a missing/expired stage-slots
// snapshot as capacity zero and clipped healthy live fleets to []: the escalation evidence matched a
// judge p50 of 29.55m with 79 outstanding goals while the hosts were fine. The repair reads an
// unreadable snapshot as unreadable — the room passes through unclipped — while a FRESH snapshot keeps
// the exact prior semantics (cap value, absent stage entry = 0). C1: fresh caps still clip (review cap 2,
// judge cap 3), a stale snapshot restores the measured rooms (review 5 · judge 5). E1 (in the .sim test,
// via a fresh subprocess against a patched COPY of fleet.ts): re-collapsing the gate to capacity zero —
// the pre-repair read of an unreadable snapshot — empties the rooms again; the un-mutated fleet.ts runs
// first as the baseline (rooms pass through), so a harness leak cannot masquerade as the mutation.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mock } from 'bun:test';
import * as realFactsMod from '../../../kit/resource-facts/index.js';
import * as realLiveMod from '../../../kit/gate-desk/live.js';
import * as realJfMod from '../../../kit/gate-desk/judge-fleet.js';
import type { SimWorldScenario } from '../types.js';

export const NOW = Date.UTC(2026, 11, 23, 15, 0, 0);
export const STALE_AT = NOW - 3 * 60 * 60_000; // 3h old — past any snapshotMaxAgeMin window

// The measured rooms the live readers return — five healthy bodies each stage. The live readers
// hand over RoomHost objects (fleetRoom matches facts by h.host and slots by h.free), so the mocks
// must pass objects: a string list would measure as an empty room and prove nothing.
export const REAL_HOSTS = ['fleet-a', 'fleet-b', 'fleet-c', 'fleet-d', 'fleet-e'];
export const ROOM_HOSTS = REAL_HOSTS.map(host => ({ host, free: 1 }));

// The ledger facts fleetRoom needs per body: same hostname, fresh, load-free, RAM to spare.
const FACTS = REAL_HOSTS.map((host) => ({
  host, source: 'ledger', state: 'active', ncpu: 32, load1: 1, memAvailGb: 64, loadAt: new Date(NOW).toISOString(),
}));

// Mutation anchors on the repaired fleet.ts (worktree source is never touched — E1 patches a COPY).
export const GATE_ANCHOR = 'if (!fresh) return null;';
export const CAP_ANCHOR = 'Number.isSafeInteger(stages[stage]?.cap) ? Math.max(0, stages[stage].cap) : 0';

export interface GateSeen { review: string[]; judge: string[] }

/** Drive liveFleetRoom against a fixture root: snapshot written at `snapshotAt` (or absent when null),
 *  the three live-reader modules mocked to the REAL_HOSTS rooms, ledger facts to the fixture hosts. */
export async function gateProof(root: string, snapshotAt: number | null): Promise<GateSeen> {
  const kit = resolve(import.meta.dir, '../../../kit');
  const fleetModule = join(kit, 'review-loop/fleet.js');
  const factsModule = join(kit, 'resource-facts/index.js');
  const liveModule = join(kit, 'gate-desk/live.js');
  const judgeFleetModule = join(kit, 'gate-desk/judge-fleet.js');
  const realFacts = await import(factsModule);
  const realLive = await import(liveModule);
  const realJf = await import(judgeFleetModule);
  mock.module(factsModule, () => ({ ...realFacts, resourceFacts: () => ({ hosts: FACTS }) }));
  mock.module(liveModule, () => ({ ...realLive, liveRoom: () => ROOM_HOSTS }));
  mock.module(judgeFleetModule, () => ({ ...realJf, liveJudgeFleet: () => ({ bodies: ROOM_HOSTS }) }));
  const { liveFleetRoom } = await import(fleetModule);
  if (snapshotAt !== null) {
    const snapDir = join(root, 'loop-agents/guardian');
    mkdirSync(snapDir, { recursive: true });
    writeFileSync(join(snapDir, 'stage-slots.json'), JSON.stringify({
      at: new Date(snapshotAt).toISOString(), stages: { review: { cap: 2 }, judge: { cap: 3 } },
    }));
  }
  return liveFleetRoom(root, NOW);
}

/** mock.module is process-global — the graph engine runs in the same process, so the scene must
 *  hand the real modules back before the engine's own machinery reads them again. */
export function restoreLiveModules() {
  mock.module(resolve(import.meta.dir, '../../../kit/resource-facts/index.js'), () => ({ ...realFactsMod }));
  mock.module(resolve(import.meta.dir, '../../../kit/gate-desk/live.js'), () => ({ ...realLiveMod }));
  mock.module(resolve(import.meta.dir, '../../../kit/gate-desk/judge-fleet.js'), () => ({ ...realJfMod }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-F4B00A0F49D045828A12-1904-PROOF',
  title: 'An unreadable stage-slots snapshot no longer clips live fleets to zero; fresh caps still clip',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'fleet-room-'));
    try {
      // C1-a fresh snapshot — the exact prior semantics: review cap 2 · judge cap 3.
      const fresh = await gateProof(join(dir, 'fresh'), NOW - 60_000);
      // C1-b stale snapshot — unreadable, not zero: both rooms pass through at their measured size.
      const stale = await gateProof(join(dir, 'stale'), STALE_AT);
      // C1-c no snapshot at all — the same pass-through.
      const absent = await gateProof(join(dir, 'absent'), null);
      ctx.recorder.event('fleet-1904.gate', { fresh, stale, absent });
      const ok = JSON.stringify(fresh) === JSON.stringify({ review: REAL_HOSTS.slice(0, 2), judge: REAL_HOSTS.slice(0, 3) })
        && JSON.stringify(stale) === JSON.stringify({ review: REAL_HOSTS, judge: REAL_HOSTS })
        && JSON.stringify(absent) === JSON.stringify({ review: REAL_HOSTS, judge: REAL_HOSTS });
      if (!ok) return { ok: false, reason: 'C1 snapshot-freshness gate mis-clips the live fleet rooms', diff: JSON.stringify({ fresh, stale, absent }) };
      return { ok: true };
    } finally { restoreLiveModules(); rmSync(dir, { recursive: true, force: true }); }
  },
}];
