import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeCheckpoint, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const at = '2026-12-21T10:00:00.000Z';
function world(ctx: SimWorldScenarioContext, name: string, ids: string[]) {
  const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const goals = Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', priority: 'P0', title: id, kind: 'implement', world: 'fleet', done: 'close with evidence', route: 'goal', why: 'synthetic', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] } satisfies GoalRow]));
  const ledger: Ledger = { goals, pregates: {}, batches: { batch: { id: 'batch', host: 'spot', goals: ids, at, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } } };
  const ports = { hosts: () => [], readBatch: () => null, prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [], mail: () => false } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId, checkpoint: loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml') };
  return { d, ledger, save: () => writeFileSync(ledgerPath(d), JSON.stringify(ledger)), events: () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-HARVEST-OUTCOME-ROW-REPAIR', title: 'Checkpoint loss and placement completion respect their actual goal',
  async run(ctx) {
    const w = world(ctx, 'checkpoint', ['ONE', 'TWO']);
    w.d.ports.fetchCheckpoints = () => ({ ok: true, refs: [] });
    w.d.ports.drain = () => ({ signal: 'interrupt', at: Date.parse(at), time: '2026-12-21T10:01:00.000Z' } as any);
    w.d.ports.machineEnded = () => true;
    w.save(); nodeCheckpoint(w.d, 'spot');
    const b = readLedger(w.d).batches.batch!;
    const event = w.events().find(e => e.kind === 'batch-harvested');
    const expected = [['ONE', 'lost', 'host lost before envelope collection', 12, null], ['TWO', 'lost', 'host lost before envelope collection', 12, null]];
    const checks: Record<string, boolean> = {
      'C1: checkpoint handoff ends the batch lost': b.state === 'lost',
      'C1: each missing envelope has its own exact lost row': JSON.stringify(b.outcomes?.map(x => [x.goal, x.class, x.reason, x.wallMin, x.peakRssMb])) === JSON.stringify(expected),
      'U1: shipped nodeCheckpoint wrote matching batch-harvested': event?.batch === 'batch' && event?.host === 'spot' && event?.envelopes === 0 && JSON.stringify(event.outcomes) === JSON.stringify(b.outcomes),
    };
    for (const source of ['board', 'subject'] as const) {
      const ids = ['LAND-REPAIR-123', 'MAIN-RED-X', 'EXTERNAL-X', 'FEATURE-X'];
      const p = world(ctx, source, ids); p.ledger.batches = {};
      for (const g of Object.values(p.ledger.goals)) { g.status = 'verified'; delete g.batch; }
      p.ledger.goals[ids[0]!]!.kind = 'land-repair'; p.ledger.goals[ids[1]!]!.kind = 'main-red'; p.ledger.goals[ids[2]!]!.external = true;
      p.d.ports.crossStatus = () => new Map(source === 'board' ? ids.map(id => [id, 'verified']) : []);
      p.d.ports.mainSubjectsRead = () => source === 'subject' ? ids.map(id => `old ${id} (#1234)`) : [];
      p.save(); nodePlace(p.d);
      const after = readLedger(p.d).goals;
      checks[`E1: ${source} does not close repair, main-red or external`] = ids.slice(0, 3).every(id => after[id]!.status === 'verified');
      checks[`E1: ${source} still closes the ordinary board goal`] = after['FEATURE-X']!.status === 'done';
      checks[`U1: shipped nodePlace emits only the ordinary skip for ${source}`] = JSON.stringify(p.events().filter(e => e.kind === 'skip-already-verified').map(e => e.goal)) === JSON.stringify(['FEATURE-X']);
    }
    ctx.recorder.event('capsule-harvest-repair.checks', { checks });
    const failures = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failures.length ? { ok: false as const, diff: failures.join(', ') } : { ok: true as const };
  },
}];
