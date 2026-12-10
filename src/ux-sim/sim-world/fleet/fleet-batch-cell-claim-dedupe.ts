// Done when: the fleet scene declares at least three seeds covering an uncontested claim and a competing-batch claim.
// Done when: completing the first batch releases the cell and a later batch can start it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { fleetDoor, loadAssignPolicy } from '../../../worker/assign.js';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

interface ClaimSeed {
  readonly id: string;
  readonly kind: 'uncontested' | 'competing';
  readonly seat: string;
  readonly expectState: 'done' | 'refused';
  readonly holder?: string;
}

const PACK_PATH = new URL('../../worlds/packs/fleet/fleet-batch-cell-claim-dedupe.yaml', import.meta.url);

function loadClaimSeeds(): ClaimSeed[] {
  const doc = parseYaml(readFileSync(PACK_PATH, 'utf8')) as { seeds?: unknown } | null;
  const seeds = Array.isArray(doc?.seeds) ? (doc.seeds as ClaimSeed[]) : [];
  if (seeds.length < 3) throw new Error(`fleet-batch-cell-claim-dedupe.yaml must declare at least 3 seeds, found ${seeds.length}`);
  const kinds = new Set(seeds.map((seed) => seed.kind));
  if (!kinds.has('uncontested') || !kinds.has('competing')) {
    throw new Error('seeds must cover an uncontested claim and a competing-batch claim');
  }
  return seeds;
}

const CELL = 'GRAPH-KIND-USAGE-KPI';
const VERSION = '0.4.5';
const NOW = Date.parse('2026-12-04T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-CELL-CLAIM-DEDUPE',
  title: 'Completing the first batch releases the cell for a later batch',
  async run(ctx) {
    const seeds = loadClaimSeeds();
    ctx.recorder.event('fleet.claim.seeds', {
      n: seeds.length,
      uncontested: seeds.filter((seed) => seed.kind === 'uncontested').map((seed) => seed.id),
      competing: seeds.filter((seed) => seed.kind === 'competing').map((seed) => seed.id),
    });
    const policy = loadAssignPolicy();
    if (!policy) throw new Error('assignment policy unavailable');
    const store = fileLeaseStore(join(ctx.universeRoot, 'nexus', 'released-cell-writer-leases.jsonl'));
    const door = fleetDoor({ policy, store, silenceMin: 45, now: () => NOW });
    let unblock!: () => void;
    const held = new Promise<void>((resolve) => { unblock = resolve; });
    const launches: string[] = [];
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) {
        launches.push(req.goal!);
        return { ok: true, workerId: `worker-${launches.length}`, driver: 'child-harness', selection: null };
      },
      async collect(id) {
        if (id === 'worker-1') await held;
        return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null,
          cleanup: { salvaged: [], removed: [id], left: [] } };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const run = (seat: string) => runFleetBatch({
      goals: [{ goal: seat, cellId: CELL }], kind: 'child-harness', fleet, cellDoor: door, claimSeat: seat,
      params: { version: VERSION }, host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true },
    });
    const first = run('batch-a');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const second = await run('batch-b');
    unblock();
    const completed = await first;
    const third = await run('batch-c');
    ctx.recorder.event('fleet.claim.released', { first: completed.envelopes[0], second: second.envelopes[0], third: third.envelopes[0], launches });
    if (second.envelopes[0]?.state !== 'refused' || completed.envelopes[0]?.state !== 'done'
      || third.envelopes[0]?.state !== 'done' || launches.join(',') !== 'batch-a,batch-c')
      return { ok: false, reason: 'completed batch does not release cell for later batch', diff: JSON.stringify({ completed: completed.envelopes, third: third.envelopes, launches }) };
    return { ok: true };
  },
}];
