// AA5A00AA9F5ADEAFAD4E: the original incident was immediate guardian-capacity refusals.
// Main's #49193 refreshes the exhausted gate snapshot rather than spinning on it.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodePlace, nodeHarvest, readLedger, type ConductorPorts, type BatchGoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-256',
  title: 'Recovery capacity retry and fleet harvest',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    policy.check.shards = ['ratchet'];
    const busy = { host: 'busy', spot: false }, spare = { host: 'spare', spot: false };
    const gateFile = join(ctx.universeRoot, 'gates.json');
    writeFileSync(gateFile, JSON.stringify([busy]));
    const calls: string[] = [];
    const check = createTrainCheck({ now: () => 0, ledger: row => ctx.recorder.event('train', row), check: async () => { throw Error('combined check'); },
      shards: { pool: async () => [busy, spare], ratchetPool: () => JSON.parse(readFileSync(gateFile, 'utf8')), run: async (_, host) => {
        calls.push(host.host);
        if (host.host === 'busy') { writeFileSync(gateFile, JSON.stringify([busy, spare])); return { verdict: 'unmeasured', detail: 'ratchet: queued for guardian capacity', signature: 'ratchet:no-free-slot' }; }
        return { verdict: 'green', detail: 'passed' };
      } } }, policy);
    const result = await check('commit-1', 'main', [], false);
    if (result.verdict !== 'green' || calls.join(',') !== 'busy,spare') return simWorldFailure('capacity retry failed', JSON.stringify({ result, calls }));

    // E1 (verdict only): both eligible hosts really refuse this shard; never use the combined check.
    // The missing capacity reason in the returned detail is a product gap, not a green assertion.
    const heldCalls: string[] = [];
    const held = createTrainCheck({ now: () => 0, ledger: row => ctx.recorder.event('train-held', row), check: async () => { throw Error('combined check'); },
      shards: { pool: async () => [busy, spare], ratchetPool: () => [busy, spare], run: async (_, host) => {
        heldCalls.push(host.host);
        return { verdict: 'unmeasured', detail: 'ratchet: queued for guardian capacity', signature: 'ratchet:no-free-slot' };
      } } }, policy);
    const heldResult = await held('commit-held', 'main', [], false);
    if (heldCalls.join(',') !== 'busy,spare' || heldResult.verdict !== 'unmeasured') return simWorldFailure('all hosts unmeasured must stay unmeasured', JSON.stringify({ result: heldResult, calls: heldCalls }));

    const dir = join(ctx.universeRoot, 'fleet', 'conductor');
    mkdirSync(dir, { recursive: true });
    const id = 'FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-256';
    const goal = { id, version: '0.4.23', kind: 'implement', world: 'ops', priority: 'P0', title: 'Recovery loop failure', done: 'repair and regression', route: 'goal', why: 'retry', status: 'autopsy', attempts: 0, at: '2026-12-21T10:00:00.000Z', triedHosts: [], goal: 'Fix recovery', brain: 'template', files: ['src/land-graph/train/check.ts'], summary: 'brain supply: no brain supplied for code (fleet-batch · capsule)' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const conductor = loadFleetConductorPolicy();
    const launches: BatchGoalRow[][] = [];
    let reply: string | null = null;
    const ports = { hosts: () => ['worker'], preemptible: () => false, accountPin: () => ({ account: null, why: 'fake' }),
      launch: (_h: string, _b: string, goals: BatchGoalRow[]) => { launches.push(goals); return { ok: true, detail: 'started' }; },
      readBatch: () => reply, prView: () => ({ state: 'OPEN', head: 'abcdef1234567890', isDraft: true }),
      shipToHq: () => ({ ok: true, pr: 123, head: 'abcdef1234567890' }), mail: () => false } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-21T10:00:00Z'), runId: 'sim', policy: { ...conductor, yield: { ...conductor.yield, explorationShare: 0 } }, ports };
    nodeAutopsy(d);
    nodePlace(d);
    if (launches.length !== 1 || JSON.stringify(launches[0]?.[0]?.files) !== JSON.stringify(['src/land-graph/train/check.ts'])) return simWorldFailure('retry lost pin', JSON.stringify({ launches, goal: readLedger(d).goals[id] }));
    reply = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=123 head=abcdef1234567890` }] });
    const harvest = nodeHarvest(d);
    if (JSON.stringify(harvest.queued) !== '[123]') return simWorldFailure('open PR not harvested', JSON.stringify(harvest));
    return { ok: true };
  },
}];
