// GOAL-CASE-REPAIR-D0C91743-19908-1-PROOF — Classify explicit gate environment-deficit outcome as gate-environment-deficit
// Drives the real runSelfImplement gate-env-retry path and causeOf / nameFailures / nodeHarvest in ctx.universeRoot.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { causeOf, loadCausePolicy, nameFailures, UNNAMED } from '../../../kit/fleet-conductor/failure-causes.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runSelfImplement, type SelfImplementSeams } from '../../../self-implement/orchestrator.js';
import { seams as baseSeams } from '../../../self-implement/test-seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GENERIC_GATE_FAILURE = 'gate failed (round 1): 2 tests failed';
const BARE_TIMEOUT_FAILURE = 'network-timeout: ETIMEDOUT while running gate';
const EXPECTED_OWNER = 'RUN-DOCTOR';
const EXPECTED_ACTION =
  'Keep the implemented branch without rework and arrange another gate measurement; do not treat the gate as passed';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-D0C91743-19908-1-PROOF',
    title: 'Classify explicit gate environment-deficit outcome as gate-environment-deficit',
    async run(ctx) {
      // C1: drive the real orchestrator gate-only retry loop on a network-timeout gate failure
      const features: string[] = [];
      let gates = 0;
      const s = baseSeams({
        features,
        inspectCodexRotation: (() => ({ reason: 'no-candidate', candidateCount: 0, knownAccountCount: 0 })) as SelfImplementSeams['inspectCodexRotation'],
        onStopAutoheal: () => {},
        gate: async () => {
          gates++;
          return {
            passed: false,
            log: 'network timeout: ETIMEDOUT while fetching packages',
            reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, childResponsibility: 'none' },
          };
        },
      });
      s.gateEnvRetry = { attempts: 2, delayMs: 0, sleep: async () => {} };
      const implResult = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, seams: s });
      assert.equal(gates, 3);
      assert.equal(features.length, 1);
      assert.equal(implResult.ok, false);
      assert.equal(implResult.stage, 'gate-failed');
      assert.equal(implResult.harvestable, true);
      assert.equal(implResult.prNumber, 7);
      assert.ok(implResult.detail);
      const actualGateOutcome = implResult.detail;

      const causePolicy = loadCausePolicy();

      // W1: real gate environment-deficit (network-timeout) outcome after gate-only retries -> gate-environment-deficit
      const w1 = causeOf({ class: 'agent-fail', reason: actualGateOutcome }, causePolicy);
      if (w1.cause !== 'gate-environment-deficit' || w1.owner !== EXPECTED_OWNER || w1.action !== EXPECTED_ACTION) {
        return simWorldFailure(
          `expected gate-environment-deficit for explicit env-deficit outcome, got ${w1.cause} (${w1.owner})`,
          JSON.stringify(w1),
        );
      }

      const w1Rows: GoalOutcome[] = [
        {
          goal: 'D0C91743952EAFC051B4-19908',
          class: 'agent-fail',
          reason: actualGateOutcome,
          wallMin: 1,
          peakRssMb: 128,
          body: 'child-harness',
        },
      ];
      nameFailures(w1Rows, causePolicy);
      assert.equal(w1Rows[0]?.cause, 'gate-environment-deficit');
      assert.equal(w1Rows[0]?.owner, EXPECTED_OWNER);
      assert.equal(w1Rows[0]?.action, EXPECTED_ACTION);

      // W2: generic gate failure and bare timeout without environment-deficit marker must not misclassify
      const w2Rows: GoalOutcome[] = [
        { goal: 'G-GENERIC', class: 'agent-fail', reason: GENERIC_GATE_FAILURE, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
        { goal: 'G-TIMEOUT', class: 'agent-fail', reason: BARE_TIMEOUT_FAILURE, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
      ];
      for (const row of w2Rows) {
        const res = causeOf({ class: row.class, reason: row.reason }, causePolicy);
        assert.notEqual(res.cause, 'gate-environment-deficit');
        assert.equal(res.cause, UNNAMED);
      }
      nameFailures(w2Rows, causePolicy);
      for (const row of w2Rows) {
        assert.notEqual(row.cause, 'gate-environment-deficit');
        assert.equal(row.cause, UNNAMED);
      }

      // Drive real nodeHarvest in ctx.universeRoot with the real orchestrator outcome
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'case-repair-d0c91743-'));
      try {
        const dir = join(root, 'agents', 'fleet');
        mkdirSync(dir, { recursive: true });
        const conductorPolicy = loadFleetConductorPolicy();
        const goalId = 'D0C91743952EAFC051B4-19908';
        writeFileSync(
          join(dir, 'ledger.json'),
          JSON.stringify({
            goals: {
              [goalId]: { id: goalId, batch: 'b-env-deficit', status: 'placed', attempts: 0 },
            },
            batches: {
              'b-env-deficit': { id: 'b-env-deficit', goals: [goalId], executionPath: 'mission', state: 'placed', host: 'spot-1' },
            },
          }),
        );
        const ports: Partial<ConductorPorts> = {
          hosts: () => ['spot-1'],
          proposalSnapshot: () => [],
          readMission: () => ({ status: 'failed', summary: actualGateOutcome }),
        };
        nodeHarvest({ dir, policy: conductorPolicy, runId: 'sim', now: new Date('2026-12-31T00:00:00Z'), ports: ports as ConductorPorts });
        const outcome = readLedger({ dir }).batches['b-env-deficit']?.outcomes?.[0];
        assert.ok(outcome);
        assert.equal(outcome.cause, 'gate-environment-deficit');
        assert.equal(outcome.owner, EXPECTED_OWNER);
        assert.equal(outcome.action, EXPECTED_ACTION);

        ctx.recorder.event('gate-environment-deficit.classified', {
          gates,
          harvestable: implResult.harvestable,
          cause: outcome.cause,
          owner: outcome.owner,
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
