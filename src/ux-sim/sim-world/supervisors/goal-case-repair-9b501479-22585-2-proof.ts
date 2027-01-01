// GOAL-CASE-REPAIR-9B501479-22585-2-PROOF — Baseline stop detail retains sentinel and redacted failure evidence
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfImplement, type SelfImplementGateResult } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { graphEndLine, parseGraphRunEnd } from '../../../worker/child-harness-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-9B501479-22585-2-PROOF',
    title: 'Baseline stop detail retains sentinel and redacted failure evidence',
    async run(ctx) {
      const cwd = join(ctx.universeRoot, 'checkout');
      mkdirSync(cwd, { recursive: true });
      const worktree = async ({ branch, base }: { branch: string; base?: string }) => ({
        path: cwd,
        branch,
        base,
        resolvedBase: 'a'.repeat(40),
        invokedHead: 'a'.repeat(40),
      });

      // 1. Hard-cap baseline-only stop (orchestrator.ts:7327-7332) with preexisting failure + secret in diagnostic
      let hardCapLaunches = 0;
      const secret = 'sk-proj-abcdefghijklmnop';
      const hardCapGate: SelfImplementGateResult = {
        passed: false,
        log: 'gate failed',
        baselineFailures: [
          {
            name: 'baseline red',
            file: 'src/cli/new-thing.test.ts',
            baselinePresence: 'missing',
            attribution: 'preexisting',
            diagnostic: `error: token ${secret}`,
          },
        ],
        reflectGateFacts: { introduced: 0, preexisting: 1, unknown: 0 },
      };
      const hardCapResult = await runSelfImplement({
        // source: src/self-implement/orchestrator.test.ts — maxReworkRounds: 2 with EXTEND exercises hard cap.
        feature: 'baseline hard cap',
        memory: false,
        maxReworkRounds: 2,
        seams: seams({
          createWorktree: worktree,
          gate: async () => hardCapGate,
          diagnose: async () => 'BUDGET: EXTEND\nREASON: one more round',
          readReworkSalvageEvidence: async () => ({ clean: true, aheadCommits: 2 }),
          launchReworkSalvage: async () => { hardCapLaunches++; },
        }),
      });
      const hardCapEndLine = graphEndLine(parseGraphRunEnd(JSON.stringify(hardCapResult)));

      // 2. Non-shadow UNCONVERGEABLE baseline-only stop (orchestrator.ts:7181-7186)
      let unconvergeableLaunches = 0;
      let diagnoses = 0;
      const baseRedGate = (): SelfImplementGateResult => ({
        passed: false,
        log: 'base red',
        baselineFailures: [
          {
            name: 'base red',
            file: 'src/index.test.ts',
            baselinePresence: 'present',
            attribution: 'preexisting',
            diagnostic: 'error: base red',
          },
        ],
        reflectGateFacts: { introduced: 0, preexisting: 1, unknown: 0 },
      });
      const unconvergeableResult = await runSelfImplement({
        // source: src/self-implement/orchestrator.test.ts — UNCONVERGEABLE on second diagnose stops rework early.
        feature: 'baseline unconvergeable',
        memory: false,
        maxReworkRounds: 5,
        reworkBudgetShadowStop: false,
        seams: seams({
          createWorktree: worktree,
          gate: async () => baseRedGate(),
          diagnose: async () => (++diagnoses === 1 ? 'BUDGET: EXTEND\nREASON: inspect first' : 'BUDGET: UNCONVERGEABLE\nREASON: base red'),
          readReworkSalvageEvidence: async () => ({ clean: true, aheadCommits: 2 }),
          launchReworkSalvage: async () => { unconvergeableLaunches++; },
        }),
      });
      const unconvergeableEndLine = graphEndLine(parseGraphRunEnd(JSON.stringify(unconvergeableResult)));

      // 3. Shadow-mode UNCONVERGEABLE hitting round > effectiveMax (orchestrator.ts:7244-7247)
      let shadowUnconvergeableLaunches = 0;
      const shadowUnconvergeableResult = await runSelfImplement({
        // source: src/self-implement/orchestrator.test.ts — shadow stop carries UNCONVERGEABLE to round cap.
        feature: 'baseline shadow unconvergeable',
        memory: false,
        maxReworkRounds: 1,
        reworkBudgetShadowStop: true,
        seams: seams({
          createWorktree: worktree,
          gate: async () => baseRedGate(),
          diagnose: async () => 'BUDGET: UNCONVERGEABLE\nREASON: base red',
          readReworkSalvageEvidence: async () => ({ clean: true, aheadCommits: 2 }),
          launchReworkSalvage: async () => { shadowUnconvergeableLaunches++; },
        }),
      });
      const shadowUnconvergeableEndLine = graphEndLine(parseGraphRunEnd(JSON.stringify(shadowUnconvergeableResult)));

      // 4. Baseline-only stop with no failed-check evidence available (W3)
      const unavailableResult = await runSelfImplement({
        // source: src/self-implement/orchestrator.test.ts — zero rework rounds reaches terminal stop immediately.
        feature: 'baseline no evidence',
        memory: false,
        maxReworkRounds: 0,
        seams: seams({
          createWorktree: worktree,
          gate: async () => ({
            passed: false,
            baselineFailures: [{ name: '', file: undefined, attribution: 'preexisting', baselinePresence: 'present' }],
            reflectGateFacts: { introduced: 0, preexisting: 1, unknown: 0 },
          }),
        }),
      });
      const unavailableEndLine = graphEndLine(parseGraphRunEnd(JSON.stringify(unavailableResult)));

      // W1: hard-cap and UNCONVERGEABLE stops keep terminationReason='blocked-by-baseline', no-retry, and salvage unchanged while detail includes sentinel + named preexisting failure
      const w1Holds = hardCapLaunches === 0 && unconvergeableLaunches === 0 && shadowUnconvergeableLaunches === 0
        && hardCapResult.ok === false && hardCapResult.stage === 'gate-failed' && hardCapResult.salvage === 'parked' && hardCapResult.terminationReason === 'blocked-by-baseline'
        && hardCapResult.detail === 'blocked-by-baseline · failed check: preexisting: src/cli/new-thing.test.ts > baseline red — error: token sk-proj-***'
        && unconvergeableResult.stage === 'gate-failed' && unconvergeableResult.outcome === 'abandoned' && unconvergeableResult.terminationReason === 'blocked-by-baseline'
        && unconvergeableResult.detail === 'blocked-by-baseline · failed check: preexisting: src/index.test.ts > base red — error: base red'
        && shadowUnconvergeableResult.stage === 'gate-failed' && shadowUnconvergeableResult.outcome === 'abandoned' && shadowUnconvergeableResult.terminationReason === 'blocked-by-baseline'
        && shadowUnconvergeableResult.detail === 'blocked-by-baseline · failed check: preexisting: src/index.test.ts > base red — error: base red';
      if (!w1Holds) {
        return simWorldFailure('W1 failed: baseline hard-cap or UNCONVERGEABLE stop changed no-retry/salvage or lost sentinel/failure', JSON.stringify({ hardCapResult, unconvergeableResult, shadowUnconvergeableResult }));
      }

      // W2: secret in failed-check diagnostic is redacted in both detail and graph end line
      const w2Holds = Boolean(hardCapResult.detail?.includes('sk-proj-***'))
        && !hardCapResult.detail?.includes('abcdefghijklmnop')
        && hardCapEndLine.includes('sk-proj-***')
        && !hardCapEndLine.includes('abcdefghijklmnop');
      if (!w2Holds) {
        return simWorldFailure('W2 failed: secret was not redacted in detail or graph end line', JSON.stringify({ detail: hardCapResult.detail, hardCapEndLine }));
      }

      // W3: when no failed-check evidence is available, detail retains sentinel and does not invent failure evidence
      const w3Holds = unavailableResult.terminationReason === 'blocked-by-baseline'
        && unavailableResult.detail === 'blocked-by-baseline · failed check: preexisting: gate failure detail unavailable'
        && unavailableEndLine.includes('blocked-by-baseline · failed check: preexisting: gate failure detail unavailable');
      if (!w3Holds) {
        return simWorldFailure('W3 failed: baseline stop without evidence lost sentinel or invented evidence', JSON.stringify({ detail: unavailableResult.detail, unavailableEndLine }));
      }

      // C1: all three baseline-only stop paths (7181-7186, 7244-7247, 7327-7332) expose sentinel + failure evidence in both detail and graphEndLine
      const c1Holds = w1Holds && w2Holds && w3Holds
        && hardCapEndLine.includes('blocked-by-baseline · failed check: preexisting: src/cli/new-thing.test.ts > baseline red — error: token sk-proj-***')
        && unconvergeableEndLine.includes('blocked-by-baseline · failed check: preexisting: src/index.test.ts > base red — error: base red')
        && shadowUnconvergeableEndLine.includes('blocked-by-baseline · failed check: preexisting: src/index.test.ts > base red — error: base red');
      if (!c1Holds) {
        return simWorldFailure('C1 failed: terminal graph end line missing sentinel or failure evidence across baseline-only paths', JSON.stringify({ hardCapEndLine, unconvergeableEndLine, shadowUnconvergeableEndLine }));
      }

      ctx.recorder.event('gate.baseline.detail', {
        hardCap: true,
        unconvergeable: true,
        shadowUnconvergeable: true,
        unavailable: true,
        redacted: true,
        graphEndLine: true,
      });
      return { ok: true };
    },
  },
];
