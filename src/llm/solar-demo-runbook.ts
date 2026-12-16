/**
 * SOLAR-DEMO-RUNBOOK (0.4.19 P1):
 * Fail-closed verifier for the 5-scene Solar-only rehearsal runbook,
 * LLM provider/model provenance (derived strictly from docs/profiles/solar-only-demo.json),
 * isolated environment pinning, and 11-16 LIVE-only-on-PASS stage gating.
 */

export const SOLAR_DEMO_SCENES = [
  'onboarding',
  'chat',
  'harness-implement',
  'graph-runner',
  'korean-output',
] as const;

export type SolarDemoSceneId = typeof SOLAR_DEMO_SCENES[number];
export type SolarSceneVerdictStatus = 'pass' | 'fail' | 'unmeasured';
export type SolarStageBadge = 'LIVE' | 'RECORDED_OR_SKIP';

export interface SolarRoleProfileEntry {
  readonly provider: string;
  readonly model: string;
}

export interface SolarOnlyProfile {
  readonly roleLlm: Readonly<Record<string, SolarRoleProfileEntry>>;
}

export interface SolarLlmCallProvenance {
  readonly runId: string;
  readonly turnId: string;
  readonly role: string;
  readonly provider: string;
  readonly model: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcome: 'ok' | 'error';
}

export interface SolarSceneReceiptInput {
  readonly sceneId: SolarDemoSceneId;
  readonly rehearsalId: string;
  readonly environmentId: string;
  readonly reportedStatus: SolarSceneVerdictStatus;
  readonly exitCode: number | null;
  readonly receiptSha256: string | null;
  /** True when the scene must include >=1 verified Solar LLM call provenance record. */
  readonly requiresLlmCall?: boolean;
  readonly llmCalls: readonly SolarLlmCallProvenance[];
}

export interface SolarSceneEvaluation {
  readonly sceneId: SolarDemoSceneId;
  readonly verdict: SolarSceneVerdictStatus;
  readonly allowedStageBadge: SolarStageBadge;
  readonly verifiedCalls: number;
  readonly reasons: readonly string[];
}

export interface SolarRehearsalEvaluation {
  readonly ok: boolean;
  readonly rehearsalId: string;
  readonly environmentId: string;
  readonly solarOnlyConfirmed: boolean;
  readonly scenes: Record<SolarDemoSceneId, SolarSceneEvaluation>;
  readonly liveEligibleScenes: readonly SolarDemoSceneId[];
  readonly fallbackRequiredScenes: readonly SolarDemoSceneId[];
  readonly reasons: readonly string[];
}

export interface SolarStagePlanValidation {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

export interface SolarRunbookDocVerification {
  readonly ok: boolean;
  readonly missingClauses: readonly string[];
}

const SHA256_RE = /^[a-f0-9]{64}$/iu;

/** Derive exact allowed `provider::model` pairs from the Solar-only role profile (no hardcoded IDs). */
export function allowedSolarPairsFromProfile(profile: SolarOnlyProfile | null | undefined): Set<string> {
  const pairs = new Set<string>();
  if (!profile || typeof profile !== 'object' || !profile.roleLlm || typeof profile.roleLlm !== 'object') {
    return pairs;
  }
  for (const entry of Object.values(profile.roleLlm)) {
    if (entry && typeof entry.provider === 'string' && entry.provider.trim() && typeof entry.model === 'string' && entry.model.trim()) {
      pairs.add(`${entry.provider.trim()}::${entry.model.trim()}`);
    }
  }
  return pairs;
}

/**
 * Adjudicate all 5 scenes of a Solar-only rehearsal in one isolated environment.
 * Fails closed on: missing scene, cross-environment drift, non-Solar fallback call,
 * missing provenance fields, invalid receipt SHA-256, or non-zero exit code.
 */
export function evaluateSolarDemoRehearsal(input: {
  readonly rehearsalId: string;
  readonly environmentId: string;
  readonly profile: SolarOnlyProfile | null | undefined;
  readonly receipts: readonly SolarSceneReceiptInput[];
}): SolarRehearsalEvaluation {
  const globalReasons: string[] = [];
  const rehearsalId = input.rehearsalId.trim();
  const environmentId = input.environmentId.trim();
  if (!rehearsalId) globalReasons.push('REHEARSAL_ID_EMPTY');
  if (!environmentId) globalReasons.push('ENVIRONMENT_ID_EMPTY');

  const allowedPairs = allowedSolarPairsFromProfile(input.profile);
  if (allowedPairs.size === 0) globalReasons.push('SOLAR_PROFILE_ALLOWLIST_EMPTY');

  const duplicates = new Set<SolarDemoSceneId>();
  const byScene = new Map<SolarDemoSceneId, SolarSceneReceiptInput>();
  for (const receipt of input.receipts) {
    if (byScene.has(receipt.sceneId)) {
      globalReasons.push(`DUPLICATE_SCENE_RECEIPT:${receipt.sceneId}`);
      duplicates.add(receipt.sceneId);
    } else {
      byScene.set(receipt.sceneId, receipt);
    }
  }

  const scenes = {} as Record<SolarDemoSceneId, SolarSceneEvaluation>;
  const liveEligibleScenes: SolarDemoSceneId[] = [];
  const fallbackRequiredScenes: SolarDemoSceneId[] = [];
  let solarOnlyViolation = allowedPairs.size === 0;
  let totalVerifiedCalls = 0;

  for (const sceneId of SOLAR_DEMO_SCENES) {
    const receipt = byScene.get(sceneId);
    if (!receipt) {
      scenes[sceneId] = {
        sceneId,
        verdict: 'unmeasured',
        allowedStageBadge: 'RECORDED_OR_SKIP',
        verifiedCalls: 0,
        reasons: ['SCENE_RECEIPT_MISSING'],
      };
      fallbackRequiredScenes.push(sceneId);
      globalReasons.push(`SCENE_UNMEASURED:${sceneId}`);
      continue;
    }

    const reasons: string[] = [];
    let verdict: SolarSceneVerdictStatus = receipt.reportedStatus;
    if (duplicates.has(sceneId) || !rehearsalId || !environmentId || allowedPairs.size === 0) {
      reasons.push(duplicates.has(sceneId) ? 'DUPLICATE_SCENE_RECEIPT' : 'REHEARSAL_CONTEXT_UNVERIFIED');
      verdict = 'unmeasured';
    }

    if (receipt.rehearsalId.trim() !== rehearsalId) {
      reasons.push('REHEARSAL_ID_MISMATCH');
      verdict = 'fail';
    }
    if (receipt.environmentId.trim() !== environmentId) {
      reasons.push('ISOLATED_ENVIRONMENT_MISMATCH');
      verdict = 'fail';
    }
    if (!receipt.receiptSha256 || !SHA256_RE.test(receipt.receiptSha256)) {
      reasons.push('RECEIPT_SHA256_MISSING_OR_INVALID');
      if (verdict === 'pass') verdict = 'unmeasured';
    }
    if (receipt.exitCode === null) {
      reasons.push('EXIT_CODE_UNMEASURED');
      if (verdict === 'pass') verdict = 'unmeasured';
    } else if (receipt.exitCode !== 0) {
      reasons.push(`NON_ZERO_EXIT_CODE:${receipt.exitCode}`);
      verdict = 'fail';
    }

    const requiresCall = sceneId !== 'onboarding' || receipt.requiresLlmCall === true;
    if (requiresCall && receipt.llmCalls.length === 0) {
      reasons.push('PROVENANCE_MISSING');
      if (verdict === 'pass') verdict = 'unmeasured';
    }

    let verifiedCalls = 0;
    for (const call of receipt.llmCalls) {
      if (!call.runId.trim() || !call.turnId.trim() || !call.role.trim() || !call.provider.trim() || !call.model.trim()) {
        reasons.push('PROVENANCE_FIELD_EMPTY');
        solarOnlyViolation = true;
        verdict = 'fail';
        continue;
      }
      const pair = `${call.provider.trim()}::${call.model.trim()}`;
      if (!allowedPairs.has(pair)) {
        reasons.push(`NON_SOLAR_PROVIDER_OR_MODEL:${pair}`);
        solarOnlyViolation = true;
        verdict = 'fail';
        continue;
      }
      if (call.outcome !== 'ok') {
        reasons.push(`LLM_CALL_FAILED:${call.role}`);
        verdict = 'fail';
        continue;
      }
      verifiedCalls += 1;
    }
    totalVerifiedCalls += verifiedCalls;

    const allowedStageBadge: SolarStageBadge = verdict === 'pass' ? 'LIVE' : 'RECORDED_OR_SKIP';
    if (allowedStageBadge === 'LIVE') liveEligibleScenes.push(sceneId);
    else {
      fallbackRequiredScenes.push(sceneId);
      globalReasons.push(`SCENE_NOT_PASS:${sceneId}:${verdict}`);
    }

    scenes[sceneId] = {
      sceneId,
      verdict,
      allowedStageBadge,
      verifiedCalls,
      reasons,
    };
  }

  const solarOnlyConfirmed = !solarOnlyViolation && totalVerifiedCalls > 0;
  if (!solarOnlyConfirmed) globalReasons.push('SOLAR_ONLY_UNCONFIRMED');

  return {
    ok: globalReasons.length === 0 && fallbackRequiredScenes.length === 0,
    rehearsalId,
    environmentId,
    solarOnlyConfirmed,
    scenes,
    liveEligibleScenes,
    fallbackRequiredScenes,
    reasons: globalReasons,
  };
}

/**
 * Enforce the 11-16 stage rule: ONLY scenes adjudicated as `pass` may be marked `LIVE`.
 * Any `fail` or `unmeasured` scene marked `LIVE` fails closed.
 */
export function validateStagePlan(
  evaluation: SolarRehearsalEvaluation,
  declaredBadges: Partial<Record<SolarDemoSceneId, SolarStageBadge>>,
): SolarStagePlanValidation {
  const violations: string[] = [];
  for (const sceneId of SOLAR_DEMO_SCENES) {
    const badge = declaredBadges[sceneId];
    if (!badge) {
      violations.push(`STAGE_BADGE_MISSING:${sceneId}`);
      continue;
    }
    const scene = evaluation.scenes[sceneId];
    if (badge === 'LIVE' && scene.verdict !== 'pass') {
      violations.push(`FORBIDDEN_LIVE_MARK_ON_NON_PASS_SCENE:${sceneId}:${scene.verdict}`);
    }
  }
  return { ok: violations.length === 0, violations };
}

/** Verify 내부 문서 `DEMO-1116-TIMELY-SOLAR` states all 5 scenes, provenance, fallback, and LIVE rules. */
export function verifySolarRunbookDocument(markdown: string): SolarRunbookDocVerification {
  const text = typeof markdown === 'string' ? markdown : '';
  const clauses: Array<{ id: string; test: RegExp }> = [
    { id: 'scene:onboarding', test: /\bonboarding\b|온보딩/iu },
    { id: 'scene:chat', test: /\bchat\b|채팅/iu },
    { id: 'scene:harness-implement', test: /\bharness-implement\b|하니스\s*구현/iu },
    { id: 'scene:graph-runner', test: /\bgraph-runner\b|그래프\s*(?:실행|러너)/iu },
    { id: 'scene:korean-output', test: /\bkorean-output\b|한국어\s*결과/iu },
    { id: 'rule:provider-model-provenance', test: /provider.*model|model.*provider/isu },
    { id: 'rule:failure-fallback', test: /녹화|대체|RECORDED_OR_SKIP/iu },
    { id: 'rule:live-only-on-pass', test: /\bLIVE\b/u },
  ];
  const missingClauses = clauses.filter((c) => !c.test.test(text)).map((c) => c.id);
  return { ok: missingClauses.length === 0, missingClauses };
}
