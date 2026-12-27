// ORGAN-THINKING-TICK — Shared single-pass thinking stage for blocked organs.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import {
  THINK_PILOT_ORGANS,
  isThinkingEnabled,
  runReadOnlyOrganChecks,
  scoreThinkingCases,
  withElanOrgans,
  type ElanObservation,
  type ElanResidentSpec,
  type ThinkDeps,
} from '../../../kit/elan-resident/index.js';
import { THINK_CASES } from '../../../kit/elan-resident/think-cases.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, BodyCtx, VoiceLlm } from '../../../loop-agent/runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeSimBrain(): VoiceLlm {
  return {
    async complete(_system, user) {
      const matched = THINK_CASES.find(c => user.includes(c.blockedReason));
      if (!matched) {
        return { text: JSON.stringify({ cause: 'blocked state observed', judgment: 'wait', owner: 'BOGUS-OWNER' }), model: 'sim-brain' };
      }
      return {
        text: JSON.stringify({
          cause: `${matched.expectedCauseKeywords[0] ?? 'blocked'}: ${matched.blockedReason}`,
          judgment: matched.expectedJudgment,
          owner: 'MODEL-INVENTED-OWNER',
        }),
        model: 'sim-brain',
      };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ORGAN-THINKING-TICK',
    title: 'Shared single-pass thinking stage for blocked organs',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'organ-thinking-tick');
      mkdirSync(dir, { recursive: true });
      const receiptPath = join(dir, 'think-receipts.jsonl');
      const map = loadLiaisonMap();
      if (!map) {
        return simWorldFailure('liaison-map missing', 'expected liaison-map to load');
      }

      const deps: ThinkDeps = {
        brain: () => makeSimBrain(),
        liaisonMap: map,
        now: () => new Date('2026-12-25T00:00:00Z'),
        receipt: row => appendFileSync(receiptPath, `${JSON.stringify(row)}\n`),
      };

      // 1. Score the 20 committed cases (must be >= 20 cases and >= 80% pass).
      const score = await scoreThinkingCases(THINK_CASES, deps);
      ctx.recorder.event('think-score', { total: score.total, passed: score.passed, ratio: score.ratio, meetsThreshold: score.meetsThreshold });
      if (score.total < 20 || score.passed < 16 || !score.meetsThreshold) {
        return simWorldFailure(`score ${score.passed}/${score.total} below 80% on 20 cases`, 'score >= 16/20');
      }

      // 2. Keep disabled by default and when score is below 80% (e.g. 15/21).
      if (isThinkingEnabled() || isThinkingEnabled({ passed: 15, total: 21 }, true)) {
        return simWorldFailure('thinking gate enabled below threshold or by default', 'disabled by default and < 80%');
      }

      // 3. One read-only run per pilot organ (FLEET-LEAD, REVIEW-LOOP), ownership from liaison-map.
      const ro = await runReadOnlyOrganChecks(
        THINK_PILOT_ORGANS,
        {
          'FLEET-LEAD': {
            kpi: 'fleet_goals_done_per_hour',
            blockedReason: THINK_CASES[0]!.blockedReason,
            facts: THINK_CASES[0]!.facts,
            stateKey: 'sim-ro-fleet',
            enabled: true,
            scoreSummary: { passed: score.passed, total: score.total },
          },
          'REVIEW-LOOP': {
            kpi: 'review_waiting',
            blockedReason: THINK_CASES[10]!.blockedReason,
            facts: THINK_CASES[10]!.facts,
            stateKey: 'sim-ro-review',
            enabled: true,
            scoreSummary: { passed: score.passed, total: score.total },
          },
        },
        deps,
      );
      ctx.recorder.event('think-readonly', { allReported: ro.allReported, organs: Object.keys(ro.organs) });
      const fl = ro.organs['FLEET-LEAD'];
      const rl = ro.organs['REVIEW-LOOP'];
      if (!ro.allReported || fl?.status !== 'ok' || rl?.status !== 'ok' || !fl.readOnly || !rl.readOnly) {
        return simWorldFailure('read-only run not reported for both pilot organs', 'FLEET-LEAD and REVIEW-LOOP ok read-only');
      }
      if (fl.targetOwner !== 'TC' || rl.targetOwner !== 'TC' || !fl.ignoredModelOwner || !rl.ignoredModelOwner) {
        return simWorldFailure('ownership not resolved via liaison-map', 'targetOwner=TC and ignoredModelOwner=true');
      }

      // 4. Drive real withElanOrgans caller against fake memory in ctx.universeRoot.
      const card = loadCard('review-loop');
      const memory = fileAgentMemory(join(dir, 'memory'), card.id, card.supervisor);
      const state = memory.readState();
      const spec: ElanResidentSpec = {
        selfCheck: { afterMin: 10 },
        brain: { model: 'sim-brain', perHourMax: 4, timeoutSec: 15, picksMax: 1 },
      };
      const inner: AgentBody = {
        observe: async (): Promise<ElanObservation> => ({
          kpi: 0,
          subjects: [],
          facts: ['review_waiting=14'],
          elan: { demand: 14, demandLine: '14 waiting', choices: [], contradiction: THINK_CASES[10]!.blockedReason },
        }),
        plan: () => [],
        actions: {},
      };
      const bodyCtx: BodyCtx = { now: new Date('2026-12-25T00:00:00Z'), card, state, recall: null, level: 'live' };

      const obsOff = await withElanOrgans(inner, spec, { agentId: 'review-loop', existence: 'Review waiting PRs.', brain: () => makeSimBrain() }).observe(bodyCtx);
      if (obsOff.facts.some(f => f.includes('[THINK]'))) {
        return simWorldFailure('withElanOrgans emitted [THINK] when disabled by default', 'no [THINK] when disabled');
      }

      const obsOn = await withElanOrgans(inner, spec, {
        agentId: 'review-loop',
        existence: 'Review waiting PRs.',
        brain: () => makeSimBrain(),
        think: { enabled: true, readOnly: true, scoreSummary: { passed: score.passed, total: score.total }, liaisonMap: map },
      }).observe(bodyCtx);
      const thinkFact = obsOn.facts.find(f => f.includes('[THINK][read-only] REVIEW-LOOP'));
      if (!thinkFact || !thinkFact.includes('owner=TC (via liaison-map)')) {
        return simWorldFailure('withElanOrgans did not emit expected [THINK][read-only] fact', 'owner=TC (via liaison-map)');
      }

      const receiptCount = readFileSync(receiptPath, 'utf8').trim().split('\n').filter(Boolean).length;
      ctx.recorder.event('think-receipts', { receiptCount });
      if (receiptCount < 22) {
        return simWorldFailure(`expected >= 22 receipts, got ${receiptCount}`, '>= 22 receipts');
      }

      return { ok: true };
    },
  },
];
