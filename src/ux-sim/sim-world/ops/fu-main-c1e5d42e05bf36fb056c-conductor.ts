import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

const CELL = 'FU-MAIN-C1E5D42E05BF36FB056C';
const FILE = 'src/release-loop/feature-store.test.ts';
const PR = 51033;
const HEAD = '1234567890abcdef1234567890abcdef12345678';

export async function measureConductor(ctx: SimWorldScenarioContext) {
  const dir = join(ctx.universeRoot, 'conductor', 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-22T04:00:00Z');
  const goal: GoalRow = {
    id: CELL, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0',
    title: CELL, done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal', external: true, why: 'failure-inbox', status: 'placed', host: 'first', batch: 'first', goal: 'Initial goal',
    contract: simCellContract(CELL), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [FILE],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [CELL], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [CELL]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw new Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Retry on second host.', hosts: () => ['second'], preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
      ? { id: CELL, state: 'failed', summary: 'PrinciplesRefusedError: principles-lint core-edge-proof @launch' }
      : { id: CELL, state: 'done', summary: `CHILD_RESULT ${CELL} pr=${PR} head=${HEAD}` }] }),
    prView: pr => pr === PR ? { state: 'OPEN', isDraft: true, head: HEAD } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  const status = readLedger(d).goals[CELL]?.status;
  if (status !== 'routed') return simWorldFailure(`E1 expected failed capsule routed for retry, observed ${status}`, `cell=${CELL}`);
  await nodeWrite(d);
  nodeVerify(d);
  const placed = nodePlace(d);
  if (placed.outcome !== 'placed' || sent.length !== 1 || sent[0]?.id !== CELL || sent[0]?.files?.[0] !== FILE)
    return simWorldFailure(`E1 expected ${CELL} placed again with ${FILE}, observed outcome=${placed.outcome}, goals=${JSON.stringify(sent)}`, 'failed first capsule');
  const harvested = nodeHarvest(d);
  const queued = Array.isArray(harvested.queued) ? harvested.queued : [];
  const recorded = readLedger(d).goals[CELL]?.pr;
  if (queued.length !== 1 || queued[0] !== PR || recorded !== PR)
    return simWorldFailure(`U1 expected open PR ${PR} queued and recorded for ${CELL}, observed queued=${JSON.stringify(queued)} recorded=${recorded}`, 'conductor harvest');
  return { ok: true as const };
}
