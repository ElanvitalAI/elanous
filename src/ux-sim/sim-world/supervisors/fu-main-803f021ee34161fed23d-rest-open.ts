import { runSelfImplement, type SelfImplementSeams } from '../../../self-implement/orchestrator.js';
import { seams as baseSeams } from '../../../self-implement/test-seams.js';
import { causeOf, loadCausePolicy, nameFailures } from '../../../kit/fleet-conductor/failure-causes.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-803F021EE34161FED23D-REST-OPEN',
  title: 'Gate network deficits keep their cause after gate-only retries',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('supervisors.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const features: string[] = [];
    let gates = 0;
    const seams = baseSeams({
      features,
      inspectCodexRotation: (() => ({ reason: 'no-candidate', candidateCount: 0, knownAccountCount: 0 })) as SelfImplementSeams['inspectCodexRotation'],
      onStopAutoheal: () => {},
      gate: async () => {
        gates++;
        return { passed: false, log: 'network timeout: ETIMEDOUT while fetching packages', reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, childResponsibility: 'none' } };
      },
    });
    // source: #65709 — reproduce the recorded gate-only retry configuration.
    seams.gateEnvRetry = { attempts: 2, delayMs: 0, sleep: async () => {} };
    // source: #65709
    const result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, seams });
    check('gate retries do not rerun implementation', gates === 3 && features.length === 1);
    check('failed gate stays failed and harvestable', !result.ok && result.stage === 'gate-failed' && result.harvestable === true && result.prNumber === 7);
    const policy = loadCausePolicy();
    const expected = { cause: 'gate-network-timeout', owner: 'GUARDIAN', action: 'Restore network access; keep the implementation for harvest without rework' };
    const actual = causeOf({ class: 'agent-fail', reason: result.detail ?? '' }, policy);
    check('single failure names cause owner and action', JSON.stringify(actual) === JSON.stringify(expected));
    const rows: GoalOutcome[] = [{ goal: 'G-NETWORK', class: 'agent-fail', reason: result.detail ?? '', wallMin: 1, peakRssMb: 128, body: 'child-harness' }];
    const named = nameFailures(rows, policy);
    check('batch names the real failed outcome', named.length === 1 && rows[0]?.cause === expected.cause && rows[0]?.owner === expected.owner && rows[0]?.action === expected.action);
    check('naming twice does not duplicate the outcome', nameFailures(rows, policy).length === 0);
    const disk = causeOf({ class: 'agent-fail', reason: 'gate failed on an environment deficit (disk-full) after gate-only retries; env-deficit, harvestable' }, policy);
    check('other deficits retain their existing classification', disk.cause === 'gate-environment-deficit' && disk.owner === 'RUN-DOCTOR' && disk.action === 'Keep the implemented branch without rework and arrange another gate measurement; do not treat the gate as passed');
    check('bare timeout stays unnamed', causeOf({ class: 'agent-fail', reason: 'network-timeout: ETIMEDOUT while running gate' }, policy).cause === 'unnamed');
    return failures.length ? simWorldFailure(failures[0]!, failures.join('\n')) : { ok: true };
  },
}];
