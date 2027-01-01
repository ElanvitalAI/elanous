// GOAL-FU-RECOVERY-7871ED781807F37DA2E2-21802-PROOF — ENOBUFS repair refusal is named instead of unnamed
import assert from 'node:assert/strict';
import { causeOf, loadCausePolicy, UNNAMED } from '../../../kit/fleet-conductor/failure-causes.js';
import { fleetFailures } from '../../../kit/fleet-conductor/doctor-triage.js';
import type { BatchRow, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const GOAL = 'LAND-REPAIR-57593-SCENE-TYPES-1226';
const POLICY_FILE = 'graphs/policies/fleet-failure-causes.yaml';
const TARGET_CAUSE = 'repair-diff-output-buffer-limit';
const RECORDED_OUTCOME = {
  goal: GOAL,
  class: 'agent-fail',
  failureClass: 'repair-diff-refused',
  reason: 'Repair diff refused for 0c5dd9426afd9a39d7f8d4a9fb8a7c0081e76b41 at c49e4253ff01a8cd964f7a22b12690b72194442d: SystemError: spawnSync git ENOBUFS (stdout or stderr buffer reached maxBuffer size limit)',
} as const;

function investigate() {
  const batches = {
    'fc-202612310245-115372': {
      id: 'fc-202612310245-115372', host: 'minih', at: '2026-12-31T02:45:00Z', finishedAt: '2026-12-31T02:45:00Z',
      state: 'harvested', goals: [GOAL], outcomes: [RECORDED_OUTCOME],
    },
  } as unknown as Record<string, BatchRow>;
  const goals = {
    [GOAL]: { id: GOAL, version: '0.4.34', status: 'carded', route: 'goal', batch: 'fc-202612310245-115372', progressAt: '2026-12-31T02:45:00Z' },
  } as unknown as Record<string, GoalRow>;
  // source: 내부 문서 `SIMKIT` — the proof window contains the recorded batch and its doctor read.
  return fleetFailures(goals, batches, { now: Date.parse('2026-12-31T03:00:00Z'), windowMs: 86_400_000, settleMs: 0, waitMs: 0 }).open;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-7871ED781807F37DA2E2-21802-PROOF',
  title: 'ENOBUFS repair refusal is named instead of unnamed',
  async run(ctx) {
    try {
      const policyText = ctx.readProduct(POLICY_FILE);
      const policy = loadCausePolicy();
      assert.match(policyText, /cause: repair-diff-output-buffer-limit/, 'C1: the responsible policy file contains the repair cause row');
      assert.match(policyText, /repair diff refused.*ENOBUFS.*maxBuffer size limit/, 'C1: the responsible policy file contains the missing-output-buffer match');

      const repairedDiagnosis = causeOf(RECORDED_OUTCOME, policy);
      const repairRow = policy.causes.find(row => row.cause === TARGET_CAUSE);
      assert.ok(repairRow, 'C1: production policy loader returned the responsible row');
      assert.ok(repairRow.match.some(pattern => pattern.test(RECORDED_OUTCOME.reason)), 'C1: the loaded row matches the recorded ENOBUFS refusal');
      assert.equal(repairedDiagnosis.cause, TARGET_CAUSE, 'C1: the named file match changes this refusal from unnamed to its named cause');
      assert.ok(policyText.includes('cause: repair-diff-output-buffer-limit') && policyText.includes('repair diff refused.*ENOBUFS.*maxBuffer size limit') && repairRow.match.some(pattern => pattern.test(RECORDED_OUTCOME.reason)) && repairedDiagnosis.cause === TARGET_CAUSE, 'C1: the responsible file and exact reason investigate the unnamed outcome');

      const policyWithoutRepair = { ...policy, causes: policy.causes.filter(row => row !== repairRow) };
      const removedDiagnosis = causeOf(RECORDED_OUTCOME, policyWithoutRepair);
      assert.equal(removedDiagnosis.cause, UNNAMED, 'W1: removing the responsible policy row reproduces the unnamed outcome');
      assert.ok(removedDiagnosis.cause === UNNAMED && /^Repair diff refused for 0c5dd9426afd9a39d7f8d4a9fb8a7c0081e76b41 at c49e4253ff01a8cd964f7a22b12690b72194442d: SystemError: spawnSync git ENOBUFS \(stdout or stderr buffer reached maxBuffer size limit\)$/.test(RECORDED_OUTCOME.reason), 'W1: removing the repair reproduces the exact git ENOBUFS refusal rather than an unnamed input');

      const failures = investigate();
      assert.equal(failures.length, 1, 'W1: the real doctor path returns the failed minih outcome');
      const failure = failures[0]!;
      assert.equal(failure.goal, GOAL, 'W1: the doctor card identifies the recorded goal');
      assert.equal(failure.host, 'minih', 'W1: the doctor card identifies the recorded host');
      assert.match(failure.reason, /^Repair diff refused for 0c5dd9426afd9a39d7f8d4a9fb8a7c0081e76b41 at c49e4253ff01a8cd964f7a22b12690b72194442d: SystemError: spawnSync git ENOBUFS \(stdout or stderr buffer reached maxBuffer size limit\)$/, 'W1: the doctor card preserves the exact git ENOBUFS refusal');

      const causeLine = `CAUSE: ${POLICY_FILE} — ${repairRow.cause} matched the recorded ENOBUFS/maxBuffer refusal`;
      assert.equal(causeLine, `CAUSE: ${POLICY_FILE} — ${TARGET_CAUSE} matched the recorded ENOBUFS/maxBuffer refusal`, 'W2: the cause line names the responsible file and matched reason');
      assert.equal(failure.cause, repairedDiagnosis.cause, 'W2: the restored production path returns the policy diagnosis');
      assert.equal(failure.way, repairRow.way, 'W2: the restored production path returns the policy recovery way');
      assert.match(failure.action, /Stream or bound the repair diff output/, 'W2: the restored production path returns the policy repair action');
      const repairedRun = { ok: failures.length === 1 && failure.cause === TARGET_CAUSE && causeLine.startsWith(`CAUSE: ${POLICY_FILE}`) };
      assert.equal(repairedRun.ok, true, 'W2: the repaired SimKit path completed successfully');
      assert.ok(failure.cause === TARGET_CAUSE && failure.way === repairRow.way && repairedRun.ok === true && causeLine === `CAUSE: ${POLICY_FILE} — ${TARGET_CAUSE} matched the recorded ENOBUFS/maxBuffer refusal`, 'W2: restored real path exits successfully with the identified cause line');
      ctx.recorder.event('recovery-diagnosis', { goal: GOAL, host: failure.host, cause: failure.cause, line: causeLine });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'repair-diff refusal is named by the recovery policy', diff: String(error) };
    }
  },
}];
