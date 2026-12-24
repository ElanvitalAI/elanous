import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50542-PROOF', title: 'Incomplete reports stay open and tell reporters what to submit',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'inbox'), now = Date.parse('2026-12-21T00:00:00Z');
    const evidence = '{"state":"failed","host":null}';
    const quick = recordFailure('gate host down', { kind: 'test', evidence }, root, now);
    const row = failures(root).find(r => r.id === quick)!;
    // An interrupted earlier run left a proof, but no failure cause.
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...row, pendingProof: 'test green' }) + '\n');
    const freshQuick = recordFailure('gate host unavailable', { kind: 'test', evidence }, root, now);
    const heal = recordFailure('disk failed', { kind: 'disk', ref: 'disk-a', evidence }, root, now);
    const handoff = recordFailure('supply failed', { kind: 'loop', ref: 'supply-refill', evidence }, root, now);
    const db = openTriggerRegistry(root);
    registerTrigger(db, { graphId: ctx.scenarioId, file: 'graphs/triggers/sim.yaml', owner: 'OP', cron: '10 * * * *', goal: { kind: 'file-mtime', path: '{seatState}/sim.md' }, goalDeadlineMin: 20, maxAttempts: 2, backoffSec: [300], cutoverAfter: 2, staleAfterMin: 20, timeZone: 'Asia/Seoul' });
    db.close();
    const loop = recordFailure('loop failed', { kind: 'loop', ref: ctx.scenarioId, evidence }, root, now);
    let acts = 0;
    await sweepFailures(root, now, { brain: async () => 'P0 quick-win QUICK', act: async () => { acts++; return 'test green'; }, register() {} });
    const find = (id: string) => failures(root).find(r => r.id === id)!;
    const message = 'No failure detail: the evidence only names the instance. Report again with the error text or a log line.';
    if (find(quick).closed !== undefined || find(quick).pendingProof !== 'test green' || acts !== 0 || find(quick).decision !== message)
      return { ok: false, reason: 'pending proof closed an incomplete record or QUICK ran', diff: JSON.stringify(find(quick)) };
    if (find(freshQuick).closed !== undefined || acts !== 0 || find(freshQuick).decision !== message)
      return { ok: false, reason: 'QUICK ran on an incomplete report', diff: JSON.stringify(find(freshQuick)) };
    for (const id of [heal, handoff, loop]) if (find(id).decision !== message || find(id).closed !== undefined)
      return { ok: false, reason: 'early route did not request failure detail', diff: JSON.stringify(find(id)) };
    // A custom goal is already in the conductor ledger before the report arrives.
    const custom = recordFailure('custom failure', { kind: 'test', goalId: 'CUSTOM-GOAL', evidence: '{"error":"broken"}' }, root, now);
    await sweepFailures(root, now + 60_000, { register() {} });
    recordFailure('custom failure', { kind: 'test', goalId: 'CUSTOM-GOAL', evidence }, root, now + 61_000, 'observe');
    const dir = join(root, 'loop-agents/fleet-conductor');
    const ledger = readLedger({ dir });
    const goal = ledger.goals['CUSTOM-GOAL'];
    if (!goal) return { ok: false, reason: 'fixture goal was not registered', diff: JSON.stringify(find(custom)) };
    let launches = 0;
    const ports: ConductorPorts = { ...liveGoalFactPorts(root), boards: () => ['0.4.23'], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => false,
      brain: async () => null, readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
      prReady: () => false, mail: () => true, prView: () => null, hosts: () => ['hand-1'], preemptible: () => false,
      launch: () => { launches++; return { ok: true, detail: 'placed' }; }, accountPin: () => ({ account: null, why: 'sim' }) };
    const placed = nodePlace({ dir, now: new Date(now + 120_000), policy: loadFleetConductorPolicy(), ports, runId: 'sim' });
    if (readLedger({ dir }).goals['CUSTOM-GOAL']?.wait?.code !== 'no-detail') return { ok: false, reason: 'custom goal was not held for missing detail', diff: JSON.stringify({ placed, goal: readLedger({dir}).goals['CUSTOM-GOAL'] }) };
    if (launches !== 0) return { ok: false, reason: 'custom goal launched without failure detail', diff: String(launches) };
    return { ok: true };
  },
}];
