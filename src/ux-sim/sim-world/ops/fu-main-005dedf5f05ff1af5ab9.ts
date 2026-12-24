// FU-MAIN-005DEDF5F05FF1AF5AB9 — RECOVERY test failure 701200C055185D650972-1839: lost capsule reaches RUN-DOCTOR and pinned retry delivers PR
// Drives the real body-captains, failure-inbox, msg-store, known-tests, and fleet-conductor graph-nodes inside ctx.universeRoot.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { inbox, reportMission } from '../../../land-graph/train/known-tests.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { reproduceCell } from './fu-main-005dedf5f05ff1af5ab9-reproduction.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL_ID = 'FU-MAIN-005DEDF5F05FF1AF5AB9';
const INCIDENT_ID = '701200C055185D650972-1839';
const PINNED_FILE = 'src/ux-sim/sim-world/ops/fu-recovery-3d28209da3410241b151-867.sim.test.ts';
const PR_NUMBER = 77;
const HEAD_SHA = '1234567890abcdef1234567890abcdef12345678';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL_ID,
    title: 'RECOVERY test failure 701200C055185D650972-1839: lost capsule reaches RUN-DOCTOR and pinned retry delivers PR',
    async run(ctx) {
      const reproduction = await reproduceCell(ctx);
      if (!reproduction.ok) return reproduction;
      // C1: Green test run raises no land report, and a lost capsule routes to RUN-DOCTOR without creating a RECOVERY cell.
      const doctorRoot = join(ctx.universeRoot, 'lost-capsule');
      const nowMs = Date.parse('2026-12-22T00:00:00Z');
      reportMission(doctorRoot, 'green-run', new Date(nowMs), 'bun test x.test.ts\n 2 pass\n 0 fail');
      const greenReports = existsSync(inbox(doctorRoot))
        ? readdirSync(inbox(doctorRoot)).filter(f => f.endsWith('.json'))
        : [];
      if (greenReports.length !== 0) {
        return simWorldFailure('green run raised report', `expected 0 reports, got ${greenReports.length}`);
      }

      const lostConductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', doctorRoot);
      mkdirSync(lostConductorDir, { recursive: true });
      writeFileSync(join(lostConductorDir, 'ledger.json'), JSON.stringify({
        goals: {},
        batches: {
          'batch-lost-1': {
            id: 'batch-lost-1', host: 'spot-1', goals: ['CELL-LOST-1'],
            at: new Date(nowMs - 60_000).toISOString(), lostAt: new Date(nowMs).toISOString(),
            state: 'lost', executionPath: 'capsule',
          },
        },
        pregates: {},
      }));
      const captains = runBodyCaptains({ stateRoot: doctorRoot, now: new Date(nowMs), census: null });
      const capsuleRow = captains.find(r => r.kind === 'capsule');
      if (capsuleRow?.failures.length !== 1) {
        return simWorldFailure('lost capsule not detected', `failures=${capsuleRow?.failures.length ?? 0}`);
      }

      const registered: string[] = [];
      await sweepFailures(doctorRoot, nowMs + 1, {
        brain: async () => 'P0 long STRUCTURAL',
        register: (_version, cell) => { registered.push(cell.id); },
      });
      const doctorRows = failures(doctorRoot);
      if (doctorRows.length !== 1 || doctorRows[0]!.owner !== 'RUN-DOCTOR' || doctorRows[0]!.status !== 'routed' || registered.length !== 0) {
        return simWorldFailure('lost capsule not routed to RUN-DOCTOR', JSON.stringify({ doctorRows, registered }));
      }
      const store = openMsgStore(join(doctorRoot, 'msg', 'messages.db'));
      try {
        const doctorMail = store.list('RUN-DOCTOR');
        const recoveryMail = store.list('RECOVERY');
        if (doctorMail.length !== 1 || doctorMail[0]!.intent !== 'request' || recoveryMail.length !== 0) {
          return simWorldFailure('RUN-DOCTOR mail mismatch', `doctor=${doctorMail.length} recovery=${recoveryMail.length}`);
        }
      } finally {
        store.close();
      }
      ctx.recorder.event('lost-capsule-routed', { owner: doctorRows[0]!.owner, status: doctorRows[0]!.status });

      // E1 + U1: Pinned retry after first capsule failure retains files/evidence and harvests open PR.
      const retryRoot = join(ctx.universeRoot, 'pinned-retry');
      const conductorDir = join(retryRoot, 'loop-agents/fleet-conductor');
      mkdirSync(conductorDir, { recursive: true });
      const retryNow = new Date('2026-12-22T04:00:00Z');
      writeFileSync(join(retryRoot, 'failure-inbox.jsonl'), JSON.stringify({
        id: INCIDENT_ID, kind: 'test', ref: `${PINNED_FILE} > lost capsule reaches RUN-DOCTOR`,
        line: `${PINNED_FILE} > lost capsule reaches RUN-DOCTOR`, evidence: 'run=sim-retry-1',
        status: 'fixing', cell: CELL_ID, goalId: CELL_ID, count: 1, submitted: +retryNow,
      }) + '\n');
      const goal: GoalRow = {
        id: CELL_ID, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0',
        title: `RECOVERY test failure ${INCIDENT_ID}`,
        done: 'Reproduce first. If already green, close with test evidence without opening a PR.',
        route: 'goal', external: true, why: `failure-inbox ${INCIDENT_ID}`,
        status: 'placed', host: 'first', batch: 'first', goal: 'Initial goal',
        contract: simCellContract(CELL_ID), attempts: 0, at: retryNow.toISOString(),
        triedHosts: ['first'], files: [PINNED_FILE],
      };
      const firstBatch = { id: 'first', host: 'first', at: retryNow.toISOString(), state: 'placed', goals: [CELL_ID], executionPath: 'capsule' };
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: { [CELL_ID]: goal }, batches: { first: firstBatch }, pregates: {} }));
      writeFileSync(join(conductorDir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

      const sent: BatchGoalRow[] = [];
      const unexpected = () => { throw new Error('Unexpected external call'); };
      const ports: ConductorPorts = {
        boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
        pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
        brain: async () => 'Retry on second host.', hosts: () => ['second'], preemptible: () => false,
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
        readBatch: host => JSON.stringify({
          plan: { slots: { slots: 1 } },
          envelopes: [host === 'first'
            ? { id: CELL_ID, state: 'failed', summary: 'PrinciplesRefusedError: principles-lint core-edge-proof @launch' }
            : { id: CELL_ID, state: 'done', summary: `CHILD_RESULT ${CELL_ID} pr=${PR_NUMBER} head=${HEAD_SHA}` }],
        }),
        prView: pr => pr === PR_NUMBER ? { state: 'OPEN', isDraft: true, head: HEAD_SHA } : null,
      };
      const deps = { dir: conductorDir, now: retryNow, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
      nodeHarvest(deps);
      nodeAutopsy(deps);
      if (readLedger(deps).goals[CELL_ID]?.status !== 'routed') {
        return simWorldFailure(`E1 expected retry status routed, observed ${readLedger(deps).goals[CELL_ID]?.status}`, 'failed capsule must be routed for retry');
      }
      await nodeWrite(deps);
      nodeVerify(deps);
      const placed = nodePlace(deps);
      if (placed.outcome !== 'placed' || sent.length !== 1 || sent[0]!.files?.[0] !== PINNED_FILE) {
        return simWorldFailure(`E1 expected placed retry with one goal and file ${PINNED_FILE}, observed outcome=${placed.outcome} goals=${sent.length} file=${sent[0]?.files?.[0]}`, JSON.stringify({ outcome: placed.outcome, files: sent[0]?.files }));
      }
      const harvested = nodeHarvest(deps);
      const queued = Array.isArray(harvested.queued) ? harvested.queued : [];
      const finalGoal = readLedger(deps).goals[CELL_ID];
      if (queued.length !== 1 || queued[0] !== PR_NUMBER || finalGoal?.pr !== PR_NUMBER) {
        return simWorldFailure(`U1 expected queued PR ${PR_NUMBER} and recorded PR ${PR_NUMBER}, observed queued=${JSON.stringify(queued)} pr=${finalGoal?.pr}`, JSON.stringify({ queued, pr: finalGoal?.pr }));
      }
      ctx.recorder.event('pinned-retry-harvested', { host: finalGoal.host, pr: finalGoal.pr });
      return { ok: true };
    },
  },
];
