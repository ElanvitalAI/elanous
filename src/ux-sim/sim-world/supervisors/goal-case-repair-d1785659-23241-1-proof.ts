// CASE-REPAIR-D1785659-23241-1 — Unconfirmed could-not-measure gate does not assert environment deficit without independent evidence
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyGateEnvDeficit } from '../../../self-implement/gate-env-retry.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-D1785659-23241-1-PROOF',
    title: 'Unconfirmed could-not-measure gate does not assert environment deficit without independent evidence',
    async run(ctx) {
      const fail = (reason: string, data: unknown) => simWorldFailure(reason, JSON.stringify(data));

      // C1: 'could not measure' or '측정 불가' alone is not classified as an environment deficit, and orchestrator does not report it as confirmed
      const c1EnVerdict = classifyGateEnvDeficit({ passed: false, log: '[typecheck] tsc could not measure' });
      const c1KoVerdict = classifyGateEnvDeficit({ passed: false, log: '측정 불가' });
      const c1Seams = seams({
        gate: async () => ({ passed: false, log: 'could not measure' }),
      });
      c1Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const c1Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: c1Seams });
      ctx.recorder.event('c1.classify', { en: c1EnVerdict, ko: c1KoVerdict, detail: c1Result.detail, harvestable: c1Result.harvestable });
      if (c1EnVerdict.envDeficit || c1EnVerdict.reason !== 'no-env-signal' || c1KoVerdict.envDeficit || c1KoVerdict.reason !== 'no-env-signal' || c1Result.harvestable !== undefined || c1Result.detail?.includes('env-deficit, harvestable') || !c1Result.detail?.includes('no diagnostic available')) {
        return fail('c1-misclassified-could-not-measure-as-env-deficit', { c1EnVerdict, c1KoVerdict, c1Result });
      }

      // W1: failed gate whose only signal is 'could not measure' or '측정 불가' without independent env-deficit evidence runs bounded gate-only retries, preserves artifacts, stays blocking, and makes no confirmed env-deficit claim
      let w1Gates = 0;
      let w1Impls = 0;
      const w1Worktree = join(ctx.universeRoot, 'w1-unmeasured-worktree');
      const w1Artifact = join(w1Worktree, 'implementation.txt');
      const w1Seams = seams({
        createWorktree: async ({ branch, base }) => {
          mkdirSync(w1Worktree, { recursive: true });
          return { path: w1Worktree, branch, base, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) };
        },
        implement: async () => {
          w1Impls++;
          writeFileSync(w1Artifact, 'implementation remains intact');
          return { ok: true, summary: 'impl' };
        },
        gate: async () => {
          w1Gates++;
          return {
            passed: false,
            log: w1Gates === 1 ? 'could not measure' : '측정 불가',
          };
        },
      });
      w1Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const w1Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: w1Seams });
      ctx.recorder.event('w1.result', { gates: w1Gates, impls: w1Impls, ok: w1Result.ok, stage: w1Result.stage, harvestable: w1Result.harvestable, prNumber: w1Result.prNumber, detail: w1Result.detail });
      if (w1Impls !== 1 || w1Gates !== 2 || w1Result.ok !== false || w1Result.stage !== 'gate-failed' || w1Result.harvestable !== undefined || w1Result.prNumber !== 7 || w1Result.worktreePath !== w1Worktree || readFileSync(w1Artifact, 'utf8') !== 'implementation remains intact' || !w1Result.detail?.includes('without a confirmed environment deficit') || w1Result.detail.includes('env-deficit, harvestable') || w1Result.detail.includes('environment deficiency')) {
        return fail('w1-unexpected-outcome', { w1Impls, w1Gates, w1Result });
      }

      // W2: failed unmeasured gate with an underlying diagnostic in its gate log includes a concise, redacted form of that diagnostic in terminal detail
      const w2Secret = 'OPENROUTER_API_KEY=sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789';
      const w2LongTail = 'x'.repeat(300);
      const w2Seams = seams({
        gate: async () => ({
          passed: false,
          log: `[typecheck] tsc could not measure: worker exited 137 ${w2Secret} ${w2LongTail}`,
        }),
      });
      w2Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const w2Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: w2Seams });
      ctx.recorder.event('w2.result', { ok: w2Result.ok, stage: w2Result.stage, detail: w2Result.detail });
      if (w2Result.ok !== false || w2Result.stage !== 'gate-failed' || !w2Result.detail?.includes('worker exited 137') || w2Result.detail.includes('abcdefghijklmnopqrstuvwxyz0123456789') || w2Result.detail.includes(w2LongTail) || !w2Result.detail.includes('...')) {
        return fail('w2-unexpected-detail', { detail: w2Result.detail });
      }

      // W3: failed unmeasured gate when no underlying diagnostic is available includes an explicit fallback message in terminal detail
      const w3Seams = seams({
        gate: async () => ({
          passed: false,
          log: 'could not measure',
        }),
      });
      w3Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const w3Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: w3Seams });
      ctx.recorder.event('w3.result', { ok: w3Result.ok, stage: w3Result.stage, detail: w3Result.detail });
      if (w3Result.ok !== false || w3Result.stage !== 'gate-failed' || !w3Result.detail?.includes('without a confirmed environment deficit') || !w3Result.detail.includes('no diagnostic available') || w3Result.detail.includes('env-deficit, harvestable')) {
        return fail('w3-unexpected-detail', { detail: w3Result.detail });
      }

      // W4: failed gate with independent evidence of an environment deficit retains confirmed environment-deficit handling
      const w4Verdict = classifyGateEnvDeficit({
        passed: false,
        log: '[typecheck] tsc could not measure: FATAL ERROR: JavaScript heap out of memory',
      });
      let w4Gates = 0;
      const w4Seams = seams({
        gate: async () => {
          w4Gates++;
          return {
            passed: false,
            log: '[typecheck] tsc could not measure: FATAL ERROR: JavaScript heap out of memory',
          };
        },
      });
      w4Seams.gateEnvRetry = { attempts: 1, delayMs: 0, sleep: async () => {} };
      const w4Result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, memory: false, seams: w4Seams });
      ctx.recorder.event('w4.result', { gates: w4Gates, ok: w4Result.ok, stage: w4Result.stage, harvestable: w4Result.harvestable, prNumber: w4Result.prNumber, detail: w4Result.detail });
      if (!w4Verdict.envDeficit || w4Verdict.kind !== 'out-of-memory' || w4Gates !== 2 || w4Result.ok !== false || w4Result.stage !== 'gate-failed' || w4Result.harvestable !== true || !w4Result.detail?.includes('env-deficit, harvestable') || !w4Result.detail.includes('out-of-memory')) {
        return fail('w4-unexpected-outcome', { w4Verdict, w4Gates, w4Result });
      }

      return { ok: true };
    },
  },
];
