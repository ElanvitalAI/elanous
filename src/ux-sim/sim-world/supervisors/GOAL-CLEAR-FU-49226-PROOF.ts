import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as reviewRecovery } from '../ops/fu-recovery-98f7731b2fc7d707f353-20.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-FU-49226-PROOF',
  title: 'Failed capsule placement and open PR harvest',
  async run(ctx) {
    const review = await reviewRecovery[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'review-recovery') });
    if (!review.ok) return review;
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const id = 'CLEAR-FU-49226';
    const at = '2026-12-21T10:00:00.000Z';
    const goal: GoalRow = { id, version: '0.4.33', priority: 'P0', title: id, kind: 'implement', world: 'supervisors', done: 'Prove recovery', route: 'goal', why: 'synthetic', at, status: 'placed', batch: 'batch', attempts: 1, triedHosts: [] };
    const ledger: Ledger = { goals: { [id]: goal }, pregates: {}, batches: { batch: { id: 'batch', host: 'worker', goals: [id], at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: { [id]: 'implement' } } } };
    const ports = { hosts: () => ['worker'], readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'CHILD_RESULT CLEAR-FU-49226 pr=321 head=abcdef1' }] }), prView: () => ({ state: 'OPEN' }), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
    writeFileSync(ledgerPath(d), JSON.stringify(ledger));
    nodeHarvest(d);
    const batch = readLedger(d).batches.batch!;
    const observed = { state: batch.state, goal: batch.outcomes?.[0]?.goal, class: batch.outcomes?.[0]?.class };
    ctx.recorder.event('open-pr-harvest', observed);
    if (JSON.stringify(observed) !== JSON.stringify({ state: 'harvested', goal: 'CLEAR-FU-49226', class: 'pr' }))
      return simWorldFailure(JSON.stringify(observed), 'Expected the open PR capsule to be harvested');
    const retryDir = join(ctx.universeRoot, 'retry', 'loop-agents', 'fleet-conductor');
    mkdirSync(retryDir, { recursive: true });
    const launches: Array<{ host: string; ids: string[] }> = [];
    const retryPorts = { hosts: () => ['worker', 'worker-2'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }), accountPin: () => ({ account: null, why: 'synthetic' }), launch: (host: string, _batch: string, goals: Array<{ id: string }>) => { launches.push({ host, ids: goals.map(g => g.id) }); return { ok: true, detail: 'started' }; }, readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'failed', summary: 'fatal: No space left on device' }] }), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [], prView: () => null, mail: () => true } as unknown as ConductorPorts;
    const retry: ConductorDeps = { ...d, dir: retryDir, ports: retryPorts };
    const first: Ledger = { ...ledger, goals: { [id]: { ...goal, host: 'worker', goal: 'Prove recovery', files: ['src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49226-PROOF.ts'] } } };
    writeFileSync(ledgerPath(retry), JSON.stringify(first));
    nodeHarvest(retry);
    const afterHarvest = readLedger(retry).goals[id]!;
    nodeAutopsy(retry);
    const afterAutopsy = readLedger(retry).goals[id]!;
    nodePlace(retry);
    const afterPlace = readLedger(retry).goals[id]!;
    const replacement = { harvested: afterHarvest.status, diagnosed: afterAutopsy.status, attempts: afterAutopsy.attempts, status: afterPlace.status, files: afterPlace.files, launches };
    ctx.recorder.event('failed-capsule-replacement', replacement);
    const expected = { harvested: 'autopsy', diagnosed: 'verified', attempts: 1, status: 'placed', files: ['src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49226-PROOF.ts'], launches: [{ host: 'worker-2', ids: ['CLEAR-FU-49226'] }] };
    if (JSON.stringify(replacement) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(replacement), 'Expected the failed pinned capsule to be placed again');
    return { ok: true };
  },
}];
