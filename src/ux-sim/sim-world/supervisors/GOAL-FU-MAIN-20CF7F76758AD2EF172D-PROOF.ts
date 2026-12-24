import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadWorkerProfilePolicy, stallSignals, workerProfiles, type RegistryFacts } from '../../../worker/profile.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-20CF7F76758AD2EF172D';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-20CF7F76758AD2EF172D-PROOF',
  title: 'Seat-tab stall recovery and pinned retry harvest',
  async run(ctx) {
    const policy = loadWorkerProfilePolicy();
    if (!policy) return simWorldFailure('worker policy unavailable');
    const now = Date.parse('2026-12-23T12:00:00Z');
    const pane: RegistryFacts = { id: 'worker-pa49', kind: 'pane-agent', host: null, owner: 'OP', parent: null,
      capabilitiesJson: null, actualState: 'working', updatedAt: new Date(now - 21 * 60_000).toISOString() };
    const profiles = (row: RegistryFacts, at = now) => workerProfiles({ now: at, policy, hands: [], registry: [row] });
    const working = profiles(pane);
    const explicit = profiles({ ...pane, actualState: 'stalled' });
    const first = stallSignals(explicit, new Set());
    const repeat = stallSignals(explicit, first.seen);
    const recovered = stallSignals(working, repeat.seen);
    const next = stallSignals(explicit, recovered.seen);
    const facts = { working: [working[0]?.body, working[0]?.state, working[0]?.stalled],
      stalled: [explicit[0]?.state, explicit[0]?.stalled], signals: [first.signals.length, repeat.signals.length, recovered.signals.length, next.signals.length] };
    ctx.recorder.event('recovery.stall', facts);
    if (JSON.stringify(facts) !== JSON.stringify({ working: ['seat-tab', 'working', false], stalled: ['stalled', true], signals: [1, 0, 0, 1] }))
      return simWorldFailure('seat-tab stall episode differs', JSON.stringify(facts));

    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = new Date(now).toISOString();
    const files = ['src/worker/profile.test.ts'];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: { id: cell, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0', title: cell, done: 'repair seat-tab stall', route: 'goal', why: 'retry', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Repair seat-tab stall', files } }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    let output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'failed', summary: 'git worktree add failed — error: cannot update ref' }] });
    const launches: { batch: string; rows: readonly BatchGoalRow[] }[] = [];
    const ports = { hosts: () => ['worker-a', 'worker-b'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, batch: string, rows: readonly BatchGoalRow[]) => { launches.push({ batch, rows }); return { ok: true, detail: 'started' }; },
      readBatch: () => output, prView: () => ({ state: 'OPEN', isDraft: true, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
    } as unknown as ConductorPorts;
    const conductorPolicy = loadFleetConductorPolicy();
    const d = { dir, now: new Date(now), policy: { ...conductorPolicy, yield: { ...conductorPolicy.yield, explorationShare: 0 } }, ports, runId: 'recovery-proof' };
    if (nodePlace(d).outcome !== 'placed' || launches[0]?.rows[0]?.files?.[0] !== 'src/worker/profile.test.ts') return simWorldFailure('first pinned placement failed');
    nodeHarvest(d, undefined, new Set([launches[0]!.batch]));
    if (readLedger(d).goals[cell]?.status !== 'autopsy') return simWorldFailure('failed capsule not harvested');
    nodeAutopsy(d);
    if (readLedger(d).goals[cell]?.status !== 'verified') return simWorldFailure('failed capsule not retryable');
    if (nodePlace(d).outcome !== 'placed' || launches.length !== 2 || launches[1]?.rows[0]?.files?.[0] !== 'src/worker/profile.test.ts' || launches[0]?.batch === launches[1]?.batch)
      return simWorldFailure('retry not pinned', JSON.stringify(launches));
    ctx.recorder.event('recovery.retry', { launches: launches.length, files: launches.map(l => l.rows[0]?.files) });
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=49232 head=aaaaaaaaaaaa` }] });
    nodeHarvest(d, undefined, new Set([launches[1]!.batch]));
    const after = readLedger(d);
    const harvest = { status: after.goals[cell]?.status, pr: after.goals[cell]?.pr, pregate: after.pregates['49232']?.state };
    ctx.recorder.event('recovery.harvest', harvest);
    if (JSON.stringify(harvest) !== JSON.stringify({ status: 'done', pr: 49232, pregate: 'queued' })) return simWorldFailure('open PR not harvested', JSON.stringify(harvest));
    return { ok: true };
  },
}];
