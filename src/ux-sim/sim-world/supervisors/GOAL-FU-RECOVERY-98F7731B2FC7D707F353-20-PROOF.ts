import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountPinFor, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { BACKENDS, makeDoor } from './FAILED-GOAL-NEXT-BRAIN.js';
import { simWorldScenarios as review } from '../ops/fu-recovery-98f7731b2fc7d707f353-20.js';
import { OTHER_FINISHED_WORK } from '../fleet/failed-goal-placed-again.js';
import type { SimWorldScenario } from '../types.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';

const id = 'FU-RECOVERY-98F7731B2FC7D707F353-20';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `GOAL-${id}-PROOF`,
  title: 'A failed capsule is placed again and the conductor harvests its open PR',
  async run(ctx) {
    const reviewResult = await review[0]!.run(ctx);
    if (!reviewResult.ok) return reviewResult;
    const now = new Date('2026-12-22T01:30:00Z');
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    const goal: GoalRow = { id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], files: ['src/kit/fleet-conductor/mission-brain.ts'], goal: `Task: Repair the failed capsule recovery.\n\n${contractDocumentBlock(simCellContract(id))}` };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: OTHER_FINISHED_WORK, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { implement: 'capsule' }, spot: { implement: 'mission' } }, limited: {} }));
    const door = makeDoor(ctx.universeRoot, +now, Date.parse('2026-12-26T21:58:00Z'));
    let output: string | null = null;
    let launches = 0;
    const openPr = { state: 'OPEN', head: 'b'.repeat(40), branch: 'fleet/recovery', isDraft: true };
    const never = () => { throw new Error('unexpected port'); };
    const ports = {
      boards: never, throughput: never, boardList: never, boardSet: never, brain: never, pregateStart: never, pregatePoll: never,
      prView: () => openPr, prReady: () => true, mail: () => true,
      hosts: () => ['sim-host'], gateway: () => false, readBatch: () => output,
      findEvidence: () => ({ files: ['src/kit/fleet-conductor/mission-brain.ts'], notes: ['A failed capsule must be placed again.'] }),
      launch: () => { launches++; return { ok: true, detail: 'launched' }; },
      accountPin: (host, spread) => accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
        missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: () => null, relay: () => ({ why: 'no relay' }) }, { host, native: true, relay: false, capsule: true, ...(spread?.busy.length ? { avoid: spread.busy } : {}) })),
      missionAvailable: () => ({ door: 'native', why: 'sim' }), relayDoor: () => ({ door: 'none', why: 'sim' }),
    } as ConductorPorts;
    const d: ConductorDeps = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, forcedCapsule: false, missionRelay: true } }, ports, runId: 'sim-run' };
    const first = nodePlace(d).outcome;
    output = JSON.stringify({ slots: 1, envelopes: [{ id, state: 'failed', summary: 'repair: no commit reached' }] });
    nodeHarvest(d);
    const failed = readLedger(d).goals[id]!.status;
    nodeAutopsy(d);
    output = null;
    const next = { ...d, now: new Date(+now + 60_000) };
    const second = nodePlace(next).outcome;
    const placed = readLedger(next).goals[id]!.status;
    output = JSON.stringify({ slots: 1, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=123 head=bbbbbbbbbbbb expect=green` }] });
    nodeHarvest(next);
    const final = readLedger(next).goals[id]!;
    const observed = { first, failed, second, placed, launches, pr: final.pr ?? null, status: final.status, prState: openPr.state };
    const expected = { first: 'placed', failed: 'autopsy', second: 'placed', placed: 'placed', launches: 2, pr: 123, status: 'done', prState: 'OPEN' };
    ctx.recorder.event('failed-capsule-open-pr', { observed, expected });
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'failed capsule did not recover and harvest the open PR', diff: JSON.stringify({ observed, expected }) };
  },
}];
