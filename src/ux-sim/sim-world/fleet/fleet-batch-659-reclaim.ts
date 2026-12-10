// Done when: fake fleet devices confirm the stalled batch is reclaimed, a replacement starts, and pending targets fall numerically.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const OLD_BATCH = 'fc-202612042255-659';
const PENDING_BEFORE = 88;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-659-RECLAIM',
  title: 'Fake fleet devices confirm reclamation, replacement, and pending-target reduction',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-reclaim');
    mkdirSync(dir, { recursive: true });
    const goals = Object.fromEntries(Array.from({ length: PENDING_BEFORE }, (_, i) => {
      const id = `G-${i}`;
      return [id, { id, version: '0.4.7', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd',
        route: 'goal', why: 'w', status: i === 0 ? 'placed' : 'verified', attempts: 0, at: '2026-12-04T22:55:00.000Z',
        triedHosts: [], goal: `g ${id}`, ...(i === 0 ? { batch: OLD_BATCH, host: 'lost-host' } : {}) }];
    }));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: { [OLD_BATCH]: {
      id: OLD_BATCH, host: 'lost-host', goals: ['G-0'], at: '2026-12-04T22:55:00.000Z', state: 'placed',
    } }, pregates: {} }));
    const launches: string[] = [];
    const reads: string[] = [];
    const ports = { hosts: () => ['replacement'], accountPin: () => ({ account: null, why: 'test' }),
      launch: (_host: string, batch: string) => { launches.push(batch); return { ok: true, detail: 'launched' }; },
      readBatch: (batch: string) => { reads.push(batch); throw new Error('lost host must not be read'); } } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const input = { dir, now: new Date('2026-12-06T04:00:00.000Z'), runId: 'sim', policy: { ...policy,
      placement: { ...policy.placement, batchGoalsMax: 6 } }, ports };
    nodeHarvest(input);
    const placed = nodePlace(input);
    const ledger = readLedger(input);
    const pendingAfter = Object.values(ledger.goals).filter(goal => goal.status === 'verified').length;
    const reduction = PENDING_BEFORE - pendingAfter;
    const replacement = launches[0] ?? '';
    const record = {
      reclaimed: ledger.batches[OLD_BATCH]?.state === 'lost',
      replacementStarted: launches.length === 1 && replacement !== OLD_BATCH && ledger.batches[replacement]?.state === 'placed',
      pendingBefore: PENDING_BEFORE, pendingAfter, reduction,
      lostHostReads: reads.length, place: placed.outcome,
    };
    ctx.recorder.event('fleet.reclaim.confirmed', record);
    writeFileSync(join(dir, 'confirmation.json'), JSON.stringify(record));
    if (!record.reclaimed || !record.replacementStarted || pendingAfter >= PENDING_BEFORE || reduction !== 6
      || !readFileSync(join(dir, 'events.jsonl'), 'utf8').includes(`"kind":"batch-lost","batch":"${OLD_BATCH}"`))
      return { ok: false, reason: 'fake devices did not confirm reclamation and numerical reduction', diff: JSON.stringify(record) };
    return { ok: true };
  },
}];
