// CASE-REPAIR-76ADF92D-18833-1 — Unconfirmed test-result-unavailable does not assert environment deficit without independent evidence
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyGateEnvDeficit } from '../../../self-implement/gate-env-retry.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-76ADF92D-18833-1-PROOF',
    title: 'Unconfirmed test-result-unavailable does not assert environment deficit without independent evidence',
    async run(ctx) {
      const fail = (reason: string, data: unknown) => simWorldFailure(reason, JSON.stringify(data));

      // C1: test-result-unavailable without independent infrastructure signal is not classified as envDeficit
      const c1Verdict = classifyGateEnvDeficit({
        passed: false,
        log: '[test] result unavailable',
        reflectGateFacts: { introduced: 0, unknownReason: 'test-result-unavailable', childResponsibility: 'none' },
      });
      ctx.recorder.event('c1.classify', c1Verdict);
      if (c1Verdict.envDeficit || c1Verdict.reason !== 'no-env-signal') {
        return fail('c1-misclassified-unavailable-as-env-deficit', c1Verdict);
      }

      // W1: test-result-unavailable with runner diagnostic (and secret) retries boundedly, stays blocking with preserved PR, and reports redacted diagnostic
      let w1Gates = 0;
      const w1Secret = 'OPENROUTER_API_KEY=sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789';
      const worktree = join(ctx.universeRoot, 'unconfirmed-worktree');
      const artifact = join(worktree, 'implementation.txt');
      const w1Seams = seams({
        createWorktree: async ({ branch, base }) => {
          mkdirSync(worktree, { recursive: true });
          return { path: worktree, branch, base, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) };
        },
        implement: async () => {
          writeFileSync(artifact, 'implementation remains intact');
          return { ok: true, summary: 'impl' };
        },
        gate: async () => {
          w1Gates++;
          return {
            passed: false,
            log: `[test] runner exited 1: worker crashed ${w1Secret}`,
            reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, unknownReason: 'test-result-unavailable', childResponsibility: 'none' },
          };
        },
      });
      w1Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const w1Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: w1Seams });
      ctx.recorder.event('w1.result', { gates: w1Gates, ok: w1Result.ok, stage: w1Result.stage, harvestable: w1Result.harvestable, prNumber: w1Result.prNumber, detail: w1Result.detail });
      if (w1Gates !== 2 || w1Result.ok !== false || w1Result.stage !== 'gate-failed' || w1Result.harvestable !== undefined || w1Result.prNumber !== 7) {
        return fail('w1-unexpected-outcome', { w1Gates, w1Result });
      }
      if (w1Result.worktreePath !== worktree || readFileSync(artifact, 'utf8') !== 'implementation remains intact') {
        return fail('w1-implementation-not-preserved', { worktreePath: w1Result.worktreePath });
      }
      if (!w1Result.detail?.includes('without a confirmed environment deficit') || !w1Result.detail.includes('worker crashed') || w1Result.detail.includes('abcdefghijklmnopqrstuvwxyz0123456789') || w1Result.detail.includes('env-deficit, harvestable')) {
        return fail('w1-unexpected-detail', { detail: w1Result.detail });
      }

      // W2: test-result-unavailable with no available runner diagnostic stays blocking with preserved PR and states no diagnostic is available
      let w2Gates = 0;
      const w2Seams = seams({
        gate: async () => {
          w2Gates++;
          return {
            passed: false,
            log: '   \n  ',
            reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, unknownReason: 'test-result-unavailable', childResponsibility: 'none' },
          };
        },
      });
      w2Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const w2Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: w2Seams });
      ctx.recorder.event('w2.result', { gates: w2Gates, ok: w2Result.ok, stage: w2Result.stage, harvestable: w2Result.harvestable, prNumber: w2Result.prNumber, detail: w2Result.detail });
      if (w2Result.ok !== false || w2Result.stage !== 'gate-failed' || w2Result.harvestable !== undefined || w2Result.prNumber !== 7) {
        return fail('w2-unexpected-outcome', { w2Gates, w2Result });
      }
      if (!w2Result.detail?.includes('without a confirmed environment deficit') || !w2Result.detail.includes('no diagnostic available') || w2Result.detail.includes('env-deficit, harvestable')) {
        return fail('w2-unexpected-detail', { detail: w2Result.detail });
      }

      // W3: supported infrastructure signal preserves environment-deficit classification
      const w3Verdict = classifyGateEnvDeficit({
        passed: false,
        log: 'GET https://registry.npmjs.org/x error: ETIMEDOUT',
        reflectGateFacts: { introduced: 0, unknownReason: 'test-result-unavailable', childResponsibility: 'none' },
      });
      if (!w3Verdict.envDeficit || w3Verdict.kind !== 'network-timeout') {
        return fail('w3-infra-signal-lost', w3Verdict);
      }
      const w3Seams = seams({
        gate: async () => ({
          passed: false,
          log: 'GET https://registry.npmjs.org/x error: ETIMEDOUT',
          reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, unknownReason: 'test-result-unavailable', childResponsibility: 'none' },
        }),
      });
      w3Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const w3Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: w3Seams });
      ctx.recorder.event('w3.result', { ok: w3Result.ok, stage: w3Result.stage, harvestable: w3Result.harvestable, prNumber: w3Result.prNumber, detail: w3Result.detail });
      if (w3Result.ok !== false || w3Result.stage !== 'gate-failed' || w3Result.harvestable !== true || !w3Result.detail?.includes('env-deficit, harvestable') || !w3Result.detail.includes('network-timeout')) {
        return fail('w3-unexpected-outcome', { w3Result });
      }

      return { ok: true };
    },
  },
];
