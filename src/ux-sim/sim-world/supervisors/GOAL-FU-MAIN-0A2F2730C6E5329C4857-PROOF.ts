import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as kingdom } from './jud-kingdom-loop.js';
import { world, goal, batchRow } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-0A2F2730C6E5329C4857';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0A2F2730C6E5329C4857-PROOF',
  title: 'Security loop passes on both engines; a failed capsule is replaced and an open PR is harvested',
  async run(ctx) {
    const security = kingdom.find(s => s.id === 'JK-SEC-LOOP');
    if (!security) return { ok: false, reason: 'security scene missing', diff: 'JK-SEC-LOOP not found' };
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = join(ctx.universeRoot, `security-${engine}-${seed}`);
      mkdirSync(universeRoot, { recursive: true });
      const result = await security.run({ ...ctx, scenarioId: security.id, engine, seed, universeRoot });
      if (!result.ok) return result;
    }
    const replacementGoal = goal(id, 'placed', 'old');
    replacementGoal.goal = `Task: Replace the capsule after the host runs out of disk.\n\n${replacementGoal.goal}`;
    const w = world(ctx.universeRoot, 'replace', { goals: [replacementGoal], batches: [batchRow('old', [id])], hosts: ['h1', 'h2'] });
    const dep = w.d('replace');
    dep.ports.failureFacts = () => new Map([[id, { status: 'open', line: 'Capsule failed: ENOSPC: no space left on device', evidence: 'ENOSPC: no space left on device' }]]);
    dep.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ENOSPC: no space left on device' }] });
    nodeHarvest(dep); nodeAutopsy(dep);
    const afterFailure = w.goals()[id];
    nodePlace(dep);
    const placed = w.goals()[id];
    if (afterFailure?.status !== 'verified' || placed?.status !== 'placed' || !placed.batch || placed.batch === 'old' || !w.seen.launched.some(x => x.endsWith(':' + id)))
      return { ok: false, reason: 'failed capsule was not replaced', diff: JSON.stringify({ afterFailure, placed, launched: w.seen.launched }) };
    const dir = join(ctx.universeRoot, 'harvest');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z'), batch = 'first', pr = 12345, head = 'a'.repeat(40);
    const ledger: Ledger = { goals: { [id]: { id, title: id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', done: 'Open a PR', route: 'goal', why: '', status: 'placed', batch, host: 'worker', attempts: 1, at: now.toISOString(), triedHosts: [] } }, batches: { [batch]: { id: batch, host: 'worker', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'mission', missionId: 'mission-one' } }, pregates: {} };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const looked: number[] = [];
    const ports = { readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }), prView: (n: number) => { looked.push(n); return { state: 'OPEN', head, isDraft: false }; } } as unknown as ConductorPorts;
    const d = { dir, now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), runId: ctx.scenarioId };
    nodeHarvest(d);
    const observed = readLedger(d);
    if (observed.batches[batch]?.state !== 'harvested' || observed.goals[id]?.pr !== pr || !looked.includes(pr))
      return { ok: false, reason: 'open PR was not harvested', diff: JSON.stringify({ batch: observed.batches[batch], goal: observed.goals[id], looked }) };
    ctx.recorder.event('fu-main.security-loop.proved', { seeds: 5, engines: 2, replacedBatch: placed.batch, harvestedPr: pr });
    return { ok: true };
  },
}];
