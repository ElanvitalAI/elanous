// FU-RECOVERY-B4C024D60EC355ABECFB-224 · landed as #49402 (APP-TRY-CHANGE).
// Measures:
//   C1 — APP-TRY-CHANGE behavior only; the incident investigation and repair remain unverified.
//   E1 — FU-RECOVERY-B4C024D60EC355ABECFB-224 is placed again on a second host after its first capsule failed, staying pinned.
//   U1 — capsule batch read and harvest; actual PR state verification is a product gap.
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { appTryChangeProof } from './APP-TRY-CHANGE.js';

const ID = 'FU-RECOVERY-B4C024D60EC355ABECFB-224';
const INCIDENT = 'B4C024D60EC355ABECFB-224';

function firstDifference(expected: unknown, observed: unknown, path = 'APP-TRY-CHANGE'): string {
  if (expected !== null && observed !== null && typeof expected === 'object' && typeof observed === 'object') {
    const expectedRecord = expected as Record<string, unknown>;
    const observedRecord = observed as Record<string, unknown>;
    for (const key of new Set([...Object.keys(expectedRecord), ...Object.keys(observedRecord)])) {
      if (JSON.stringify(expectedRecord[key]) !== JSON.stringify(observedRecord[key])) {
        return firstDifference(expectedRecord[key], observedRecord[key], `${path}.${key}`);
      }
    }
  }
  return `${path} is wrong: expected ${JSON.stringify(expected) ?? 'undefined'}, observed ${JSON.stringify(observed) ?? 'undefined'}.`;
}

async function verifyRecoveryPlacementAndHarvest(root: string) {
  const dir = join(root, 'conductor/loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T04:00:00Z');
  const head = '1dfe4bddcbce0000000000000000000000000000';
  const brief = JSON.stringify({
    line: 'RECOVERY loop failure B4C024D60EC355ABECFB-224',
    ref: 'run-batch/49402',
    evidence: 'APP-TRY-CHANGE',
    id: INCIDENT,
    count: 1,
  });
  const goal: GoalRow = {
    id: ID,
    version: '0.4.25',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'RECOVERY loop failure ' + INCIDENT,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
    route: 'goal',
    external: true,
    why: 'failure-inbox ' + INCIDENT,
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Investigate the reported failure. Failure inbox row: ' + brief,
    contract: simCellContract(ID),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files: [
      'src/ux-sim/sim-world/supervisors/APP-TRY-CHANGE.sim.test.ts',
      'src/ux-sim/sim-world/supervisors/APP-TRY-CHANGE.ts',
      'src/ux-sim/worlds/expect/supervisors/APP-TRY-CHANGE.json',
      'src/ux-sim/worlds/packs/supervisors/APP-TRY-CHANGE.yaml',
    ],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [ID], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [ID]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

  const sent: BatchGoalRow[] = [];
  const batchReads: { host: string; batch: string }[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected,
    boardList: () => [],
    boardSet: unexpected,
    throughput: unexpected,
    mail: unexpected,
    pregateStart: unexpected,
    pregatePoll: unexpected,
    prReady: unexpected,
    brain: async () => 'Investigate the reported failure.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: (host, batch) => {
      batchReads.push({ host, batch });
      return JSON.stringify({
        plan: { slots: { slots: 1 } },
        envelopes: [host === 'first'
          ? {
              id: ID,
              state: 'failed',
              summary: 'mission startup failed before receipt',
            }
          : { id: ID, state: 'done', summary: `CHILD_RESULT ${ID} pr=49402 head=${head}` }],
      });
    },
    prView: (pr) => pr === 49402 ? { state: 'OPEN', isDraft: false, head } : null,
  };

  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  const placedAgain = readLedger(d).goals[ID];
  assert.equal(placedAgain?.status, 'placed');
  assert.equal(placedAgain?.host, 'second');
  assert.notEqual(placedAgain?.batch, 'first');
  assert.equal(placedAgain?.why, 'failure-inbox ' + INCIDENT);
  assert.equal(sent[0]?.id, ID);

  batchReads.length = 0;
  const harvested = nodeHarvest(d);
  assert.ok(batchReads.some((read) => read.host === 'second' && read.batch === placedAgain?.batch),
    `U1 capsule harvest expected a read of second/${placedAgain?.batch}, observed ${JSON.stringify(batchReads)}`);
  assert.deepEqual(harvested.queued, [49402]);
  assert.equal(readLedger(d).goals[ID]?.status, 'done');
  assert.equal(readLedger(d).goals[ID]?.pr, 49402);
  return { host: placedAgain?.host, pr: readLedger(d).goals[ID]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-B4C024D60EC355ABECFB-224-PROOF',
    title: 'APP-TRY-CHANGE drift protection holds at the real entry point, and failed recovery re-places pinned and harvests its open PR',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fu-recovery-224-'));
      try {
        ctx.recorder.step('c1-app-try-change');
        const { seen, expected } = await appTryChangeProof(root, process.env.SIM_APP_TRY_CHANGE_MUTATE === '1');
        if (JSON.stringify(seen) !== JSON.stringify(expected)) {
          return simWorldFailure(
            `${firstDifference(expected, seen)}\n${JSON.stringify({ seen, expected })}`,
            'APP-TRY-CHANGE behavior differs from the expected result',
          );
        }

        ctx.recorder.step('e1-u1-recovery-placement-and-harvest');
        const recovery = await verifyRecoveryPlacementAndHarvest(root);
        ctx.recorder.event('recovery.b4c024d6', {
          cleanApply: seen.clean.apply,
          driftApply: seen.drift.apply,
          ...recovery,
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
