import { mkdtempSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { NO_DETAIL } from '../../../kit/failure-inbox/detail.js';
import { goalFactReader, liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';

export default async function scenario(ctx: { tmpDir: string }) {
  const root = mkdtempSync(join(ctx.tmpDir, 'state-'));
  const now = Date.parse('2026-12-23T00:00:00Z');
  const evidence = '{"state":"failed","host":null,"cell":null}';
  let remedies = 0;
  const quick = recordFailure('gate host down', { kind: 'loop', evidence }, root, now);
  await sweepFailures(root, now, { act: async () => { remedies++; return 'quick receipt'; } });
  const q = failures(root).find(r => r.id === quick)!;
  const quickHeld = remedies === 0 && q.receipt === undefined && !q.closed && q.decision === NO_DETAIL;

  const customGoal = 'CUSTOM-REPAIR-50542';
  const custom = recordFailure('a failure', { kind: 'other', goalId: customGoal, evidence }, root, now + 1);
  const facts = goalFactReader(liveGoalFactPorts(root), () => {});
  const customHeld = facts.detail(customGoal) === false && facts.detail('UNRELATED') === true;

  const heal = recordFailure('heal instance', { kind: 'host', evidence }, root, now + 2);
  const handoff = recordFailure('handoff instance', { kind: 'other', handoff: 'cell-supply', evidence }, root, now + 3);
  const registry = openTriggerRegistry(root);
  const loopId = customGoal.toLowerCase();
  registerTrigger(registry, { graphId: loopId, file: 'graphs/ops/health-monitor.yaml', owner: 'OP', cron: '* * * * *', goal: { kind: 'file-mtime', path: '{stateRoot}/proof.stamp' }, goalDeadlineMin: 15, maxAttempts: 2, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 15 });
  registry.close();
  const loop = recordFailure('loop instance', { kind: 'loop', ref: loopId, evidence }, root, now + 4);
  await sweepFailures(root, now + 5, { act: async () => 'quick receipt' });
  const rows = failures(root);
  const earlyHeld = [heal, handoff, loop].every(id => { const r = rows.find(x => x.id === id); return !!r && !r.closed && r.decision === NO_DETAIL; });
  const customStillOpen = !rows.find(r => r.id === custom)?.closed;
  const dir = join(root, 'fleet'); mkdirSync(dir, { recursive: true });
  const goal = { id: customGoal, version: '0.4.6', kind: 'implement', world: 'ops', priority: 'P0', title: customGoal, done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-22T00:00:00Z', triedHosts: [], goal: 'repair failure' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [customGoal]: goal }, batches: {}, pregates: {} }));
  let launches = 0;
  const ports = { ...liveGoalFactPorts(root), hosts: () => ['test'], batchHost: () => ({ hostname: 'test', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }), accountPin: () => ({ account: null, why: 'test' }), launch: () => { launches++; return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
  const deps: ConductorDeps = { now: new Date(now + 10), dir, runId: 'proof', policy: loadFleetConductorPolicy(), ports };
  nodePlace(deps);
  const placed = readLedger(deps).goals[customGoal];
  const placementHeld = launches === 0 && ((placed.status === 'verified' && placed.wait?.code === 'no-detail') || (placed.status === 'card' && placed.why === 'Evidence search found no files or records; needs further detail.'));
  const checks = [
    { name: 'QUICK remedy cannot close instance-only failure', pass: quickHeld, detail: `remedies=${remedies} closed=${q.closed} decision=${q.decision}` },
    { name: 'custom goal ID maps to its instance-only failure', pass: customHeld && customStillOpen },
    { name: 'HEAL, handoff and loop owner retain NO_DETAIL', pass: earlyHeld },
    { name: 'placement holds the custom repair goal without launching', pass: placementHeld, detail: `launches=${launches} status=${placed.status} wait=${placed.wait?.code} why=${placed.why}` },
  ];
  return { checks, verdict: checks.every(x => x.pass) ? 'pass' as const : 'fail' as const };
}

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
    const held = readLedger({ dir }).goals['CUSTOM-GOAL'];
    if (held?.wait?.code !== 'no-detail' && !(held?.status === 'card' && held.why === 'Evidence search found no files or records; needs further detail.')) return { ok: false, reason: 'custom goal was not held for missing detail', diff: JSON.stringify({ placed, goal: held }) };
    if (launches !== 0) return { ok: false, reason: 'custom goal launched without failure detail', diff: String(launches) };
    const { checks, verdict } = await scenario({ tmpDir: ctx.universeRoot });
    ctx.recorder.event('no-detail', { checks });
    return verdict === 'pass' ? { ok: true } : simWorldFailure(JSON.stringify(checks), 'no-detail record closed or dispatched');
  },
}];
