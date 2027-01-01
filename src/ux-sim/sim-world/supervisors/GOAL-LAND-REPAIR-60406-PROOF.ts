import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRepairConductorFleet } from '../../../kit/elan-implement/live.js';
import { runGoal } from '../../../land-graph/goal-flow/live.js';
import { simWorldScenarios as previous } from './GOAL-LAND-REPAIR-51546-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60406-PROOF',
  title: 'A new goal request restarts a terminated worker while main gates remain intact',
  async run(ctx) {
    const main = previous.find(scene => scene.id === 'GOAL-LAND-REPAIR-51546-PROOF');
    if (!main) return simWorldFailure('previous proof missing', 'GOAL-LAND-REPAIR-51546-PROOF');
    const prior = await main.run(ctx);
    if (!prior.ok) return simWorldFailure('previous proof failed', JSON.stringify(prior));
    const root = join(ctx.universeRoot, 'restart-goal');
    const fleet = liveRepairConductorFleet(root);
    const goal = 'Repair src/land-graph/goal-flow/live.ts for a new request';
    const request = { target: 'child-harness' as const, owner: 'goal-to-main', goal, params: { elan: 'goal-to-main' } };
    const first = await fleet.spawn(request);
    if (!first.ok) return simWorldFailure('initial spawn refused', first.refused);
    const id = fleet.goalIdFor(request);
    const file = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    ledger.goals[id].status = 'done';
    ledger.goals[id].pr = 42;
    ledger.goals[id].summary = 'old result';
    writeFileSync(file, JSON.stringify(ledger));
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'goal-to-main.jsonl'), JSON.stringify({ node: 'worker-spawn', outcome: 'ok', at: '2026-12-23T00:00:00Z', sec: 0, requestGoal: id, goal: id, worker: first.workerId }) + '\n');
    const result = await runGoal(root, root, { goal }, false, { exec: async () => ({ rc: 1, out: '', err: 'fixture: no worktree' }) });
    const next = JSON.parse(readFileSync(file, 'utf8')).goals[id];
    const observed = { status: next.status, pr: next.pr ?? null, summary: next.summary ?? null, resultPr: result.pr };
    ctx.recorder.event('land.repair.60406.restart', observed);
    if (observed.status !== 'verified' || observed.pr !== null || observed.summary !== null || observed.resultPr !== 0) {
      return simWorldFailure('terminated worker was not restarted', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
