import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'bun:test';
import solarProfile from '../../docs/profiles/solar-only-demo.json';
import {
  SOLAR_DEMO_SCENES,
  allowedSolarPairsFromProfile,
  evaluateSolarDemoRehearsal,
  validateStagePlan,
  verifySolarRunbookDocument,
  type SolarDemoSceneId,
  type SolarSceneReceiptInput,
  type SolarStageBadge,
} from './solar-demo-runbook.js';

const runbookPath = fileURLToPath(new URL('../../docs/conductor/DEMO-1116-TIMELY-SOLAR.md', import.meta.url));
const runbookMarkdown = readFileSync(runbookPath, 'utf-8');

const sha = (label: string) => createHash('sha256').update(label).digest('hex');

function makePassingRehearsalReceipts(rehearsalId: string, environmentId: string): SolarSceneReceiptInput[] {
  const implementEntry = solarProfile.roleLlm.implement;
  const classifyEntry = solarProfile.roleLlm.classify;
  const graphGrowEntry = solarProfile.roleLlm['graph-grow'];
  return [
    {
      sceneId: 'onboarding',
      rehearsalId,
      environmentId,
      reportedStatus: 'pass',
      exitCode: 0,
      receiptSha256: sha('s1-onboarding'),
      requiresLlmCall: false,
      llmCalls: [],
    },
    {
      sceneId: 'chat',
      rehearsalId,
      environmentId,
      reportedStatus: 'pass',
      exitCode: 0,
      receiptSha256: sha('s2-chat'),
      llmCalls: [
        {
          runId: `${rehearsalId}-s2`,
          turnId: 'turn-1',
          role: 'implement',
          provider: implementEntry.provider,
          model: implementEntry.model,
          startedAt: '2026-11-15T13:00:00Z',
          finishedAt: '2026-11-15T13:00:04Z',
          outcome: 'ok',
        },
      ],
    },
    {
      sceneId: 'harness-implement',
      rehearsalId,
      environmentId,
      reportedStatus: 'pass',
      exitCode: 0,
      receiptSha256: sha('s3-harness'),
      llmCalls: [
        {
          runId: `${rehearsalId}-s3`,
          turnId: 'turn-1',
          role: 'implement',
          provider: implementEntry.provider,
          model: implementEntry.model,
          startedAt: '2026-11-15T13:01:00Z',
          finishedAt: '2026-11-15T13:01:12Z',
          outcome: 'ok',
        },
      ],
    },
    {
      sceneId: 'graph-runner',
      rehearsalId,
      environmentId,
      reportedStatus: 'pass',
      exitCode: 0,
      receiptSha256: sha('s4-graph'),
      llmCalls: [
        {
          runId: `${rehearsalId}-s4`,
          turnId: 'turn-1',
          role: 'classify',
          provider: classifyEntry.provider,
          model: classifyEntry.model,
          startedAt: '2026-11-15T13:02:00Z',
          finishedAt: '2026-11-15T13:02:03Z',
          outcome: 'ok',
        },
        {
          runId: `${rehearsalId}-s4`,
          turnId: 'turn-2',
          role: 'graph-grow',
          provider: graphGrowEntry.provider,
          model: graphGrowEntry.model,
          startedAt: '2026-11-15T13:02:04Z',
          finishedAt: '2026-11-15T13:02:09Z',
          outcome: 'ok',
        },
      ],
    },
    {
      sceneId: 'korean-output',
      rehearsalId,
      environmentId,
      reportedStatus: 'pass',
      exitCode: 0,
      receiptSha256: sha('s5-korean'),
      llmCalls: [
        {
          runId: `${rehearsalId}-s5`,
          turnId: 'turn-1',
          role: 'implement',
          provider: implementEntry.provider,
          model: implementEntry.model,
          startedAt: '2026-11-15T13:03:00Z',
          finishedAt: '2026-11-15T13:03:05Z',
          outcome: 'ok',
        },
      ],
    },
  ];
}

describe('SOLAR-DEMO-RUNBOOK: 5-scene runbook contract, Solar-only provenance & LIVE-only-on-PASS gate', () => {
  test('real docs/conductor/DEMO-1116-TIMELY-SOLAR.md covers all 5 scenes, provenance, failure fallback, and LIVE gate', () => {
    const doc = verifySolarRunbookDocument(runbookMarkdown);
    expect(doc.ok).toBe(true);
    expect(doc.missingClauses).toEqual([]);

    const emptyDoc = verifySolarRunbookDocument('# Incomplete');
    expect(emptyDoc.ok).toBe(false);
    // 출처: 내부 문서 `DEMO-1116-TIMELY-SOLAR`
    expect(emptyDoc.missingClauses.length).toBeGreaterThan(0);
  });

  test('full 5-scene isolated rehearsal with profile-pinned Solar provenance passes and allows LIVE on all 5 scenes', () => {
    const allowed = allowedSolarPairsFromProfile(solarProfile);
    // 출처: 내부 문서 `DEMO-1116-TIMELY-SOLAR`
    expect(allowed.size).toBeGreaterThan(0);

    const evaluation = evaluateSolarDemoRehearsal({
      rehearsalId: 'rehearsal-1115-01',
      environmentId: 'isolated-env-01',
      profile: solarProfile,
      receipts: makePassingRehearsalReceipts('rehearsal-1115-01', 'isolated-env-01'),
    });

    expect(evaluation.ok).toBe(true);
    expect(evaluation.solarOnlyConfirmed).toBe(true);
    expect(evaluation.liveEligibleScenes).toEqual([...SOLAR_DEMO_SCENES]);
    expect(evaluation.fallbackRequiredScenes).toEqual([]);

    const allLive = Object.fromEntries(SOLAR_DEMO_SCENES.map((s) => [s, 'LIVE'])) as Record<SolarDemoSceneId, SolarStageBadge>;
    expect(validateStagePlan(evaluation, allLive)).toEqual({ ok: true, violations: [] });
  });

  test('fails closed on silent non-Solar fallback, missing provenance, environment mismatch, and forbidden LIVE marking', () => {
    const receipts = makePassingRehearsalReceipts('rehearsal-1115-02', 'isolated-env-02');
    // Inject a silent non-Solar fallback in scene 4 (graph-runner) and missing receipt SHA in scene 5
    const tampered: SolarSceneReceiptInput[] = receipts.map((r) => {
      if (r.sceneId === 'graph-runner') {
        return {
          ...r,
          llmCalls: [
            ...r.llmCalls,
            {
              runId: 'rehearsal-1115-02-s4',
              turnId: 'turn-fallback',
              role: 'classify',
              provider: 'fallback-provider',
              model: 'fallback-provider/non-solar-fixture',
              startedAt: '2026-11-15T13:02:10Z',
              finishedAt: '2026-11-15T13:02:11Z',
              outcome: 'ok',
            },
          ],
        };
      }
      if (r.sceneId === 'korean-output') {
        return { ...r, receiptSha256: null };
      }
      return r;
    });

    const evaluation = evaluateSolarDemoRehearsal({
      rehearsalId: 'rehearsal-1115-02',
      environmentId: 'isolated-env-02',
      profile: solarProfile,
      receipts: tampered,
    });

    expect(evaluation.ok).toBe(false);
    expect(evaluation.solarOnlyConfirmed).toBe(false);
    expect(evaluation.scenes['graph-runner'].verdict).toBe('fail');
    expect(evaluation.scenes['graph-runner'].allowedStageBadge).toBe('RECORDED_OR_SKIP');
    expect(evaluation.scenes['graph-runner'].reasons.some((reason) => reason.startsWith('NON_SOLAR_PROVIDER_OR_MODEL'))).toBe(true);
    expect(evaluation.scenes['korean-output'].verdict).toBe('unmeasured');
    expect(evaluation.scenes['korean-output'].allowedStageBadge).toBe('RECORDED_OR_SKIP');

    // Marking failed/unmeasured scenes LIVE fails closed
    const badStagePlan = validateStagePlan(evaluation, {
      onboarding: 'LIVE',
      chat: 'LIVE',
      'harness-implement': 'LIVE',
      'graph-runner': 'LIVE',
      'korean-output': 'LIVE',
    });
    expect(badStagePlan.ok).toBe(false);
    expect(badStagePlan.violations).toContain('FORBIDDEN_LIVE_MARK_ON_NON_PASS_SCENE:graph-runner:fail');
    expect(badStagePlan.violations).toContain('FORBIDDEN_LIVE_MARK_ON_NON_PASS_SCENE:korean-output:unmeasured');

    // Marking only passing scenes LIVE and non-passing scenes RECORDED_OR_SKIP passes stage safety
    const safeStagePlan = validateStagePlan(evaluation, {
      onboarding: 'LIVE',
      chat: 'LIVE',
      'harness-implement': 'LIVE',
      'graph-runner': 'RECORDED_OR_SKIP',
      'korean-output': 'RECORDED_OR_SKIP',
    });
    expect(safeStagePlan).toEqual({ ok: true, violations: [] });
  });

  test('failure injections: rejects cross-environment scene drift, missing scene receipt, and empty/unreadable profile', () => {
    const receipts = makePassingRehearsalReceipts('rehearsal-1115-03', 'isolated-env-A')
      .filter((r) => r.sceneId !== 'korean-output')
      .map((r) => r.sceneId === 'chat' ? { ...r, environmentId: 'isolated-env-B' } : r);

    const evaluation = evaluateSolarDemoRehearsal({
      rehearsalId: 'rehearsal-1115-03',
      environmentId: 'isolated-env-A',
      profile: null,
      receipts,
    });

    expect(evaluation.ok).toBe(false);
    expect(evaluation.reasons).toContain('SOLAR_PROFILE_ALLOWLIST_EMPTY');
    expect(evaluation.scenes.chat.reasons).toContain('ISOLATED_ENVIRONMENT_MISMATCH');
    expect(evaluation.scenes['korean-output'].verdict).toBe('unmeasured');
    expect(evaluation.scenes['korean-output'].reasons).toContain('SCENE_RECEIPT_MISSING');
  });
});

test('failure evidence is not erased by missing provenance, and callers cannot waive required calls', () => {
  const receipts = makePassingRehearsalReceipts('rehearsal-1115-01', 'isolated-env-01');
  const injected = receipts.map(r => r.sceneId === 'chat'
    ? { ...r, exitCode: 1, llmCalls: [] }
    : r.sceneId === 'graph-runner' ? { ...r, requiresLlmCall: false, llmCalls: [] } : r);
  const result = evaluateSolarDemoRehearsal({ rehearsalId: 'rehearsal-1115-01', environmentId: 'isolated-env-01', profile: solarProfile, receipts: injected });
  expect(result.scenes.chat.verdict).toBe('fail');
  expect(result.scenes['graph-runner'].verdict).toBe('unmeasured');
  expect(result.scenes['graph-runner'].allowedStageBadge).toBe('RECORDED_OR_SKIP');
});

test('duplicate scene evidence cannot be declared LIVE', () => {
  const receipts = makePassingRehearsalReceipts('rehearsal-1115-01', 'isolated-env-01');
  const result = evaluateSolarDemoRehearsal({ rehearsalId: 'rehearsal-1115-01', environmentId: 'isolated-env-01', profile: solarProfile, receipts: [...receipts, { ...receipts[1], exitCode: 1 }] });
  expect(result.scenes.chat.allowedStageBadge).toBe('RECORDED_OR_SKIP');
  expect(validateStagePlan(result, { chat: 'LIVE' }).ok).toBe(false);
});
