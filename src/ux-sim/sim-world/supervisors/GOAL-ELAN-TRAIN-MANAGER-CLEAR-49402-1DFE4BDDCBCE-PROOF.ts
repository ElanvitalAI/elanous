// GOAL-ELAN-TRAIN-MANAGER-CLEAR-49402-1DFE4BDDCBCE-PROOF · clear-49402-1dfe4bddcbce (#49402 APP-TRY-CHANGE).
// Proves:
//   C1 — APP-TRY-CHANGE supervisor passes on both legacy and graph engines through the real simulator verdict path
//        (runSimWorldPackInProcess), and with SIM_APP_TRY_CHANGE_MUTATE=1 (drift comparison disabled) both engines
//        return RED (fail:regression) through that same simulator verdict path.
//   E1 — ELAN-TRAIN-MANAGER-CLEAR-49402-1DFE4BDDCBCE is placed again on a second host after its first capsule failed,
//        staying pinned.
//   U1 — The fleet conductor harvests ELAN-TRAIN-MANAGER-CLEAR-49402-1DFE4BDDCBCE with its PR open.
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'ELAN-TRAIN-MANAGER-CLEAR-49402-1DFE4BDDCBCE';
const HEAD = '1dfe4bddcbced0aa548f954d00543234a2c08a7b';
const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect/supervisors/APP-TRY-CHANGE.json');

async function verifyAppTryChangeSimulatorVerdicts(root: string) {
  const intactDir = join(root, 'sim-intact');
  const mutDir = join(root, 'sim-mutated');
  mkdirSync(intactDir, { recursive: true });
  mkdirSync(mutDir, { recursive: true });

  const prev = process.env.SIM_APP_TRY_CHANGE_MUTATE;
  delete process.env.SIM_APP_TRY_CHANGE_MUTATE;
  try {
    const intact = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: PACK_ROOT,
      only: 'APP-TRY-CHANGE',
      seed: 1,
      engine: 'both',
      expectFile: EXPECT_FILE,
      expectBaseFile: null,
      runDir: intactDir,
    });
    const intactRows = intact.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`);
    assert.deepEqual(intactRows, ['legacy:pass:pass', 'graph:pass:pass']);

    process.env.SIM_APP_TRY_CHANGE_MUTATE = '1';
    const mutated = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: PACK_ROOT,
      only: 'APP-TRY-CHANGE',
      seed: 1,
      engine: 'both',
      expectFile: EXPECT_FILE,
      expectBaseFile: null,
      runDir: mutDir,
    });
    const mutatedRows = mutated.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`);
    assert.deepEqual(mutatedRows, ['legacy:fail:regression', 'graph:fail:regression']);
    return { intactRows, mutatedRows };
  } finally {
    if (prev === undefined) delete process.env.SIM_APP_TRY_CHANGE_MUTATE;
    else process.env.SIM_APP_TRY_CHANGE_MUTATE = prev;
  }
}

async function verifyClearPlacementAndHarvest(root: string) {
  const dir = join(root, 'conductor/loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T14:00:00Z');
  const goal: GoalRow = {
    id: ID,
    version: '0.4.25',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'clear-49402-1dfe4bddcbce',
    done: 'Repair on main in a new PR. Do not merge.',
    route: 'goal',
    external: true,
    why: 'clear-49402-1dfe4bddcbce',
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Repair on main in a new PR and verify mutated supervisor RED verdict through simulator.',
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
    brain: async () => 'Repair on main in a new PR.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: (host) => JSON.stringify({
      plan: { slots: { slots: 1 } },
      envelopes: [host === 'first'
        ? {
            id: ID,
            state: 'failed',
            summary: 'mission startup failed before receipt',
          }
        : { id: ID, state: 'done', summary: `CHILD_RESULT ${ID} pr=49402 head=${HEAD}` }],
    }),
    prView: (pr) => pr === 49402 ? { state: 'OPEN', isDraft: false, head: HEAD } : null,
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
  assert.equal(placedAgain?.why, 'clear-49402-1dfe4bddcbce');
  assert.equal(sent[0]?.id, ID);

  const harvested = nodeHarvest(d);
  assert.deepEqual(harvested.queued, [49402]);
  assert.equal(readLedger(d).goals[ID]?.status, 'done');
  assert.equal(readLedger(d).goals[ID]?.pr, 49402);
  return { host: placedAgain?.host, pr: readLedger(d).goals[ID]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49402-1DFE4BDDCBCE-PROOF',
    title: 'APP-TRY-CHANGE passes intact and fails RED when mutated through the real simulator verdict path, and failed capsule re-places pinned and harvests open PR',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'clear-49402-'));
      try {
        ctx.recorder.step('c1-app-try-change-simulator-verdicts');
        const verdicts = await verifyAppTryChangeSimulatorVerdicts(root).catch((err) => err);
        if (verdicts instanceof Error) {
          return simWorldFailure('legacy:pass:pass / legacy:fail:regression', verdicts.message);
        }

        ctx.recorder.step('e1-u1-clear-placement-and-harvest');
        const recovery = await verifyClearPlacementAndHarvest(root);
        ctx.recorder.event('clear.49402.proved', {
          ...verdicts,
          ...recovery,
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
