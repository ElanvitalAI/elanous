import { describe, expect, test } from 'bun:test';
import { loadCard } from '../../loop-agent/card.js';
import type { AgentState } from '../../loop-agent/memory.js';
import type { AgentBody, BodyCtx, VoiceLlm } from '../../loop-agent/runtime.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { withElanOrgans, type ElanObservation, type ElanResidentSpec } from './index.js';
import { THINK_CASES } from './think-cases.js';
import {
  THINK_ENABLED_DEFAULT,
  THINK_PILOT_ORGANS,
  isThinkingEnabled,
  parseThinkResponse,
  resolveOrganOwnership,
  runReadOnlyOrganChecks,
  runThinkingTick,
  scoreThinkingCases,
  type ThinkDeps,
} from './think.js';

function makeDeterministicCaseBrain(): VoiceLlm {
  return {
    async complete(_system, user) {
      const matched = THINK_CASES.find(c => user.includes(c.blockedReason));
      if (!matched) {
        return { text: JSON.stringify({ cause: 'unknown blocked state', judgment: 'wait', owner: 'FAKE-OWNER' }), model: 'sim-brain' };
      }
      // Deliberately inject a bogus model owner to verify code ignores it and uses liaison-map.
      return {
        text: JSON.stringify({
          cause: `${matched.expectedCauseKeywords[0] ?? 'blocked'} detected: ${matched.blockedReason}`,
          judgment: matched.expectedJudgment,
          owner: 'MODEL-INVENTED-OWNER',
        }),
        model: 'sim-brain',
      };
    },
  };
}

describe('ORGAN-THINKING-TICK (src/kit/elan-resident/think.ts)', () => {
  test('disabled by default and when score is below 80% on 20+ cases', () => {
    expect(THINK_ENABLED_DEFAULT).toBe(false);
    expect(isThinkingEnabled()).toBe(false);
    expect(isThinkingEnabled({ passed: 20, total: 20 }, false)).toBe(false);
    // Previous run 15/21 (<80%) keeps the feature off even if explicitly enabled
    expect(isThinkingEnabled({ passed: 15, total: 21 }, true)).toBe(false);
    // Below min cases (19/19) keeps the feature off
    expect(isThinkingEnabled({ passed: 19, total: 19 }, true)).toBe(false);
    // 16/20 (80%) enables it when explicitly enabled
    expect(isThinkingEnabled({ passed: 16, total: 20 }, true)).toBe(true);
  });

  test('resolves ownership in code via liaison-map and ignores model-supplied owner', async () => {
    const map = loadLiaisonMap();
    expect(map).not.toBeNull();
    const fl = resolveOrganOwnership('FLEET-LEAD', map, 'fleet_goals_done_per_hour');
    const rl = resolveOrganOwnership('REVIEW-LOOP', map, 'review_waiting');
    expect(fl?.organ).toBe('FLEET-LEAD');
    expect(fl?.up).toBe('TC');
    expect(rl?.organ).toBe('REVIEW-LOOP');
    expect(rl?.up).toBe('TC');
    expect(rl?.deputy).toBe('TRAIN-MANAGER');

    const parsed = parseThinkResponse('{"cause":"canary failed","judgment":"escalate","owner":"ROGUE-OWNER"}');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.ignoredOwnerField).toBe(true);
      expect(parsed.value.judgment).toBe('escalate');
    }

    const res = await runThinkingTick(
      {
        organ: 'REVIEW-LOOP',
        kpi: 'review_waiting',
        blockedReason: 'land queue blocked',
        stateKey: 'k1',
        enabled: true,
        readOnly: true,
      },
      {
        brain: () => ({
          async complete() {
            return { text: '{"cause":"land queue blocked","judgment":"handoff-deputy","owner":"SOMEONE-ELSE"}', model: 'sim' };
          },
        }),
        liaisonMap: map,
      },
    );
    expect(res.status).toBe('ok');
    if (res.status === 'ok') {
      expect(res.targetOwner).toBe('TRAIN-MANAGER');
      expect(res.ignoredModelOwner).toBe(true);
    }
  });

  test('check 1: repeated state, concurrent calls, and mid-flight failure cleanup', async () => {
    let calls = 0;
    const marks: Record<string, string> = {};
    const deps: ThinkDeps = {
      brain: () => ({
        async complete() {
          calls++;
          await new Promise(r => setTimeout(r, 15));
          return { text: '{"cause":"slot full","judgment":"wait"}', model: 'sim' };
        },
      }),
      marks,
    };

    // Concurrent calls for the same stateKey: only one runs
    const [a, b] = await Promise.all([
      runThinkingTick({ organ: 'REVIEW-LOOP', blockedReason: 'slots full', stateKey: 'dup-1', enabled: true }, deps),
      runThinkingTick({ organ: 'REVIEW-LOOP', blockedReason: 'slots full', stateKey: 'dup-1', enabled: true }, deps),
    ]);
    expect(calls).toBe(1);
    expect([a.status, b.status].sort()).toEqual(['ok', 'skipped-duplicate']);

    // Repeated call after completion: skipped-duplicate via marks
    const c = await runThinkingTick({ organ: 'REVIEW-LOOP', blockedReason: 'slots full', stateKey: 'dup-1', enabled: true }, deps);
    expect(c.status).toBe('skipped-duplicate');
    expect(calls).toBe(1);

    // Mid-flight failure does not mark as done and cleans up inFlight lock
    const failDeps: ThinkDeps = {
      brain: () => ({ async complete() { throw new Error('network cut'); } }),
      marks,
    };
    const failed = await runThinkingTick({ organ: 'FLEET-LEAD', blockedReason: 'canary down', stateKey: 'cut-1', enabled: true }, failDeps);
    expect(failed.status).toBe('blocked');
    expect(marks['elan:think:FLEET-LEAD:cut-1']).toBeUndefined();

    // Retry after mid-flight failure can run
    const recovered = await runThinkingTick({ organ: 'FLEET-LEAD', blockedReason: 'canary down', stateKey: 'cut-1', enabled: true }, deps);
    expect(recovered.status).toBe('ok');
  });

  test('check 2 & 3: failures never become ok/done and edge inputs are handled safely', async () => {
    const cases: Array<[string, VoiceLlm | null]> = [
      ['null-brain', null],
      ['empty-answer', { async complete() { return { text: '   ', model: 'sim' }; } }],
      ['broken-json', { async complete() { return { text: '{not json', model: 'sim' }; } }],
      ['unknown-judgment', { async complete() { return { text: '{"cause":"x","judgment":"magic"}', model: 'sim' }; } }],
      ['missing-cause', { async complete() { return { text: '{"cause":"","judgment":"wait"}', model: 'sim' }; } }],
    ];
    for (const [label, llm] of cases) {
      const res = await runThinkingTick(
        { organ: 'FLEET-LEAD', blockedReason: `reason-${label}`, stateKey: label, enabled: true, readOnly: true },
        { brain: () => llm },
      );
      expect(res.status).toBe('blocked');
    }

    // Edge: unknown organ, empty organ, null liaisonMap, empty blockedReason
    const unowned = await runThinkingTick(
      { organ: 'GHOST-ORGAN', blockedReason: 'stuck', enabled: true },
      { brain: () => makeDeterministicCaseBrain() },
    );
    expect(unowned.status).toBe('unowned');

    const emptyOrgan = await runThinkingTick(
      { organ: '', blockedReason: 'stuck', enabled: true },
      { brain: () => makeDeterministicCaseBrain() },
    );
    expect(emptyOrgan.status).toBe('unowned');

    const nullMap = await runThinkingTick(
      { organ: 'FLEET-LEAD', blockedReason: 'stuck', enabled: true },
      { brain: () => makeDeterministicCaseBrain(), liaisonMap: null },
    );
    expect(nullMap.status).toBe('unowned');

    const emptyReason = await runThinkingTick(
      { organ: 'FLEET-LEAD', blockedReason: '   ', enabled: true },
      { brain: () => makeDeterministicCaseBrain() },
    );
    expect(emptyReason.status).toBe('blocked');
  });

  test('20 committed cases score >= 80% and one read-only run per pilot organ reports', async () => {
    expect(THINK_CASES.length).toBeGreaterThanOrEqual(20);
    const deps: ThinkDeps = { brain: () => makeDeterministicCaseBrain(), now: () => new Date('2026-12-25T00:00:00Z') };
    const score = await scoreThinkingCases(THINK_CASES, deps);
    expect(score.total).toBe(20);
    expect(score.passed).toBe(20);
    expect(score.ratio).toBeGreaterThanOrEqual(0.8);
    expect(score.meetsThreshold).toBe(true);

    const readOnly = await runReadOnlyOrganChecks(
      THINK_PILOT_ORGANS,
      {
        'FLEET-LEAD': {
          kpi: 'fleet_goals_done_per_hour',
          blockedReason: THINK_CASES[0]!.blockedReason,
          facts: THINK_CASES[0]!.facts,
          stateKey: 'ro-fleet',
          enabled: true,
          scoreSummary: { passed: score.passed, total: score.total },
        },
        'REVIEW-LOOP': {
          kpi: 'review_waiting',
          blockedReason: THINK_CASES[10]!.blockedReason,
          facts: THINK_CASES[10]!.facts,
          stateKey: 'ro-review',
          enabled: true,
          scoreSummary: { passed: score.passed, total: score.total },
        },
      },
      deps,
    );
    expect(readOnly.allReported).toBe(true);
    expect(readOnly.organs['FLEET-LEAD']?.status).toBe('ok');
    expect(readOnly.organs['REVIEW-LOOP']?.status).toBe('ok');
    expect(readOnly.organs['FLEET-LEAD']?.readOnly).toBe(true);
    expect(readOnly.organs['REVIEW-LOOP']?.readOnly).toBe(true);
  });

  test('check 5: wired to withElanOrgans caller (disabled by default, active when enabled & threshold met)', async () => {
    const card = loadCard('review-loop');
    const spec: ElanResidentSpec = {
      selfCheck: { afterMin: 10 },
      brain: { model: 'sim-brain', perHourMax: 4, timeoutSec: 15, picksMax: 1 },
    };
    const inner: AgentBody = {
      observe: async (): Promise<ElanObservation> => ({
        kpi: 0,
        subjects: [],
        facts: ['review_waiting=14'],
        elan: {
          demand: 14,
          demandLine: '14 waiting',
          choices: [],
          contradiction: THINK_CASES[10]!.blockedReason,
        },
      }),
      plan: () => [],
      actions: {},
    };
    const state: AgentState = {
      lastTickAt: null,
      ticks: 0,
      lastKpi: null,
      kpiOk: null,
      breachSince: null,
      kpiHistory: [],
      acted: {},
      sent: {},
      voiceTurns: [],
      patterns: {},
      failStreak: {},
      marks: {},
    };
    const ctx: BodyCtx = { now: new Date('2026-12-25T00:00:00Z'), card, state, recall: null, level: 'live' };

    // Disabled by default: no [THINK] fact emitted
    const disabledBody = withElanOrgans(inner, spec, {
      agentId: 'review-loop',
      existence: 'Review waiting PRs.',
      brain: () => makeDeterministicCaseBrain(),
    });
    const obsDisabled = await disabledBody.observe(ctx);
    expect(obsDisabled.facts.some(f => f.includes('[THINK]'))).toBe(false);

    // Enabled with >=80% score: emits [THINK][read-only] fact with liaison-map owner TC
    const enabledBody = withElanOrgans(inner, spec, {
      agentId: 'review-loop',
      existence: 'Review waiting PRs.',
      brain: () => makeDeterministicCaseBrain(),
      think: {
        enabled: true,
        readOnly: true,
        scoreSummary: { passed: 20, total: 20 },
      },
    });
    const obsEnabled = await enabledBody.observe(ctx);
    const thinkLine = obsEnabled.facts.find(f => f.includes('[THINK][read-only] REVIEW-LOOP'));
    expect(thinkLine).toBeDefined();
    expect(thinkLine).toContain('owner=TC (via liaison-map)');
  });
});
