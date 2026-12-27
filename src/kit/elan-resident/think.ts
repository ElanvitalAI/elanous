// kit/elan-resident/think — shared single-pass thinking stage for blocked organs (ORGAN-THINKING-TICK).
//
// S: when a resident organ becomes blocked (rule gates exhausted, contradiction, or brain unavailable), it needs a single-pass
//    diagnosis before escalating or parking.
// C: earlier attempts let the model invent owners or fell below 80% (15/21), so the feature stayed off.
// Q: how do we add a shared, single-pass thinking stage that keeps ownership deterministic in code and stays disabled until ≥80%?
// A: ① resolve ownership in code via `liaison-map` (model only outputs `cause` + `judgment`, any model-supplied `owner` is ignored);
//    ② feature-gated off by default (`THINK_ENABLED_DEFAULT = false`) until ≥20 committed cases score ≥80%;
//    ③ single-pass + idempotent per `organ:stateKey` (no duplicate runs, fail-closed on empty/timeout/invalid JSON);
//    ④ read-only mode reports diagnosis per organ without mutating marks or executing actions (action verification = ORGAN-ACTION-VERIFY).
import type { VoiceLlm } from '../../loop-agent/runtime.js';
import { loadLiaisonMap, mainAddress, type Answerable, type LiaisonMap } from '../liaison/index.js';

export const THINK_PILOT_ORGANS = ['FLEET-LEAD', 'REVIEW-LOOP'] as const;
export const THINK_ENABLED_DEFAULT = false;

export const THINK_JUDGMENTS = ['escalate', 'retry', 'wait', 'park', 'handoff-deputy'] as const;
export type ThinkJudgment = typeof THINK_JUDGMENTS[number];

export interface OrganOwnership {
  readonly organ: string;
  readonly owner: string;
  readonly up: string | null;
  readonly deputy: string | null;
  readonly answerable: Answerable;
  readonly slaMin: number;
}

export interface ThinkScoreSummary {
  readonly passed: number;
  readonly total: number;
}

export interface BlockedOrganInput {
  readonly organ: string;
  readonly blockedReason: string;
  readonly kpi?: string;
  readonly facts?: readonly string[];
  readonly stateKey?: string;
  readonly readOnly?: boolean;
  readonly enabled?: boolean;
  readonly scoreSummary?: ThinkScoreSummary | null;
  readonly timeoutMs?: number;
}

export interface ThinkModelOutput {
  readonly cause: string;
  readonly judgment: ThinkJudgment;
  readonly confidence?: number;
}

export interface ThinkDeps {
  brain(timeoutMs: number): VoiceLlm | null;
  readonly liaisonMap?: LiaisonMap | null;
  readonly marks?: Record<string, string>;
  readonly now?: () => Date;
  receipt?(row: Record<string, unknown>): void;
}

export type ThinkResult =
  | {
      readonly status: 'ok';
      readonly organ: string;
      readonly cause: string;
      readonly judgment: ThinkJudgment;
      readonly targetOwner: string;
      readonly ownership: OrganOwnership;
      readonly readOnly: boolean;
      readonly ignoredModelOwner: boolean;
      readonly reportLine: string;
    }
  | {
      readonly status: 'disabled' | 'skipped-duplicate' | 'unowned' | 'blocked';
      readonly organ: string;
      readonly readOnly: boolean;
      readonly reason: string;
      readonly ownership?: OrganOwnership | null;
      readonly reportLine: string;
    };

export interface ThinkCase {
  readonly id: string;
  readonly organ: string;
  readonly kpi?: string;
  readonly blockedReason: string;
  readonly facts: readonly string[];
  readonly stateKey: string;
  readonly expectedJudgment: ThinkJudgment;
  readonly expectedTargetOwner: string;
  readonly expectedCauseKeywords: readonly string[];
}

export interface ThinkCaseScore {
  readonly id: string;
  readonly organ: string;
  readonly passed: boolean;
  readonly reason: string;
  readonly result: ThinkResult;
}

export interface ThinkScoreReport {
  readonly total: number;
  readonly passed: number;
  readonly ratio: number;
  readonly meetsThreshold: boolean;
  readonly cases: readonly ThinkCaseScore[];
}

export interface ReadOnlyOrganReport {
  readonly at: string;
  readonly organs: Readonly<Record<string, ThinkResult>>;
  readonly allReported: boolean;
}

const inFlightKeys = new Set<string>();

/** Feature gate: remains disabled by default unless explicitly enabled AND score (if supplied) meets ≥80% on ≥20 cases. */
export function isThinkingEnabled(score?: ThinkScoreSummary | null, explicitEnable: boolean = THINK_ENABLED_DEFAULT): boolean {
  if (explicitEnable !== true) return false;
  if (!score) return true;
  if (!Number.isFinite(score.total) || !Number.isFinite(score.passed) || score.total < 20 || score.passed < 0) {
    return false;
  }
  return score.passed / score.total >= 0.8;
}

/** Resolve organ ownership deterministically in code from liaison-map. Never invents an owner. */
export function resolveOrganOwnership(organ: string, map: LiaisonMap | null = loadLiaisonMap(), kpi?: string): OrganOwnership | null {
  const raw = organ.trim();
  if (!raw || !map) return null;
  const canonical = mainAddress(map, raw);
  const actor = map.actors.get(canonical);
  if (!actor) return null;
  const stageOwner = kpi ? map.kpiTree.stages.find(st => st.kpi === kpi)?.owner : undefined;
  return {
    organ: actor.address,
    owner: stageOwner || actor.address,
    up: actor.up ?? null,
    deputy: actor.deputy ?? null,
    answerable: actor.answerable,
    slaMin: actor.slaMin,
  };
}

function targetOwnerForJudgment(ownership: OrganOwnership, judgment: ThinkJudgment): string {
  if (judgment === 'escalate') return ownership.up ?? ownership.owner;
  if (judgment === 'handoff-deputy') return ownership.deputy ?? ownership.up ?? ownership.owner;
  return ownership.owner;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Parse model output: only `cause` and `judgment` are accepted; any `owner` field from the model is discarded. */
export function parseThinkResponse(
  raw: string,
): { readonly ok: true; readonly value: ThinkModelOutput; readonly ignoredOwnerField: boolean } | { readonly ok: false; readonly error: string } {
  const obj = extractJsonObject(raw);
  if (!obj) return { ok: false, error: 'invalid-or-empty-json' };
  const cause = typeof obj.cause === 'string' ? obj.cause.trim() : '';
  if (!cause) return { ok: false, error: 'missing-cause' };
  const judgmentRaw = typeof obj.judgment === 'string' ? obj.judgment.trim().toLowerCase() : '';
  if (!THINK_JUDGMENTS.includes(judgmentRaw as ThinkJudgment)) {
    return { ok: false, error: `unknown-judgment:${judgmentRaw || 'empty'}` };
  }
  const confidence = typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
    ? Math.max(0, Math.min(1, obj.confidence))
    : undefined;
  const ignoredOwnerField = 'owner' in obj && obj.owner !== undefined && obj.owner !== null && String(obj.owner).trim() !== '';
  return {
    ok: true,
    value: { cause, judgment: judgmentRaw as ThinkJudgment, ...(confidence !== undefined ? { confidence } : {}) },
    ignoredOwnerField,
  };
}

function buildThinkPrompt(input: BlockedOrganInput, ownership: OrganOwnership): { system: string; user: string } {
  const system = [
    'You are the single-pass diagnostic stage for a blocked supervisor organ.',
    'Identify ONLY the root cause and a judgment from the allowed list.',
    'Do NOT choose or output an owner; ownership is resolved in code via liaison-map.',
    `Allowed judgments: ${THINK_JUDGMENTS.join(', ')}.`,
    'Reply with a single JSON object: {"cause":"<concise root cause>","judgment":"<one allowed judgment>"}.',
  ].join('\n');
  const user = [
    `Organ: ${ownership.organ}`,
    ...(input.kpi ? [`KPI: ${input.kpi}`] : []),
    `Blocked reason: ${input.blockedReason.trim()}`,
    ...(input.facts?.length ? ['Facts:', ...input.facts.slice(0, 12).map(f => `- ${f}`)] : []),
  ].join('\n');
  return { system, user };
}

/** Shared single-pass thinking stage for a blocked organ. */
export async function runThinkingTick(input: BlockedOrganInput, deps: ThinkDeps): Promise<ThinkResult> {
  const organRaw = input.organ.trim();
  const readOnly = input.readOnly === true;
  const now = (deps.now?.() ?? new Date()).toISOString();

  if (!isThinkingEnabled(input.scoreSummary, input.enabled ?? THINK_ENABLED_DEFAULT)) {
    const reason = input.enabled === true ? 'threshold-not-met' : 'feature-disabled';
    return {
      status: 'disabled',
      organ: organRaw || 'UNKNOWN',
      readOnly,
      reason,
      reportLine: `[THINK] ${organRaw || 'UNKNOWN'} skipped (${reason})`,
    };
  }

  const map = deps.liaisonMap !== undefined ? deps.liaisonMap : loadLiaisonMap();
  const ownership = resolveOrganOwnership(organRaw, map, input.kpi);
  if (!ownership) {
    return {
      status: 'unowned',
      organ: organRaw || 'UNKNOWN',
      readOnly,
      reason: map ? 'organ-not-in-liaison-map' : 'liaison-map-unreadable',
      ownership: null,
      reportLine: `[THINK] ${organRaw || 'UNKNOWN'} blocked (ownership unresolved via liaison-map)`,
    };
  }

  const blockedReason = input.blockedReason.trim();
  if (!blockedReason) {
    return {
      status: 'blocked',
      organ: ownership.organ,
      readOnly,
      reason: 'empty-blocked-reason',
      ownership,
      reportLine: `[THINK] ${ownership.organ} blocked (empty blockedReason)`,
    };
  }

  const stateKey = (input.stateKey ?? blockedReason).trim().slice(0, 160);
  const dedupeKey = `elan:think:${ownership.organ}:${stateKey}`;
  if (!readOnly && deps.marks?.[dedupeKey]) {
    return {
      status: 'skipped-duplicate',
      organ: ownership.organ,
      readOnly,
      reason: 'already-thought-for-state',
      ownership,
      reportLine: `[THINK] ${ownership.organ} skipped duplicate (${stateKey})`,
    };
  }
  if (inFlightKeys.has(dedupeKey)) {
    return {
      status: 'skipped-duplicate',
      organ: ownership.organ,
      readOnly,
      reason: 'in-flight',
      ownership,
      reportLine: `[THINK] ${ownership.organ} skipped concurrent in-flight (${stateKey})`,
    };
  }

  inFlightKeys.add(dedupeKey);
  try {
    const timeoutMs = input.timeoutMs ?? 15_000;
    let llm: VoiceLlm | null = null;
    try { llm = deps.brain(timeoutMs); } catch { llm = null; }
    if (!llm) {
      try { deps.receipt?.({ at: now, organ: ownership.organ, status: 'blocked', reason: 'brain-unavailable', readOnly }); } catch { /* observation */ }
      return {
        status: 'blocked',
        organ: ownership.organ,
        readOnly,
        reason: 'brain-unavailable',
        ownership,
        reportLine: `[THINK]${readOnly ? '[read-only]' : ''} ${ownership.organ} blocked (brain unavailable; owner=${ownership.owner})`,
      };
    }

    const prompt = buildThinkPrompt(input, ownership);
    let rawText = '';
    try {
      const out = await llm.complete(prompt.system, prompt.user);
      rawText = out?.text ?? '';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try { deps.receipt?.({ at: now, organ: ownership.organ, status: 'blocked', reason: `brain-error:${msg.slice(0, 120)}`, readOnly }); } catch { /* observation */ }
      return {
        status: 'blocked',
        organ: ownership.organ,
        readOnly,
        reason: `brain-error:${msg.slice(0, 120)}`,
        ownership,
        reportLine: `[THINK]${readOnly ? '[read-only]' : ''} ${ownership.organ} blocked (${msg.slice(0, 80)})`,
      };
    }

    const parsed = parseThinkResponse(rawText);
    if (!parsed.ok) {
      try { deps.receipt?.({ at: now, organ: ownership.organ, status: 'blocked', reason: parsed.error, readOnly }); } catch { /* observation */ }
      return {
        status: 'blocked',
        organ: ownership.organ,
        readOnly,
        reason: parsed.error,
        ownership,
        reportLine: `[THINK]${readOnly ? '[read-only]' : ''} ${ownership.organ} blocked (${parsed.error})`,
      };
    }

    const targetOwner = targetOwnerForJudgment(ownership, parsed.value.judgment);
    if (!readOnly && deps.marks) {
      deps.marks[dedupeKey] = now;
    }
    const reportLine = `[THINK]${readOnly ? '[read-only]' : ''} ${ownership.organ}: cause="${parsed.value.cause}" judgment=${parsed.value.judgment} owner=${targetOwner} (via liaison-map)`;
    try {
      deps.receipt?.({
        at: now,
        organ: ownership.organ,
        status: 'ok',
        cause: parsed.value.cause,
        judgment: parsed.value.judgment,
        targetOwner,
        ignoredModelOwner: parsed.ignoredOwnerField,
        readOnly,
      });
    } catch { /* observation */ }

    return {
      status: 'ok',
      organ: ownership.organ,
      cause: parsed.value.cause,
      judgment: parsed.value.judgment,
      targetOwner,
      ownership,
      readOnly,
      ignoredModelOwner: parsed.ignoredOwnerField,
      reportLine,
    };
  } finally {
    inFlightKeys.delete(dedupeKey);
  }
}

/** Score a set of committed blocked-organ cases against expected judgment, liaison-map owner, and cause keywords. */
export async function scoreThinkingCases(cases: readonly ThinkCase[], deps: ThinkDeps): Promise<ThinkScoreReport> {
  const results: ThinkCaseScore[] = [];
  for (const c of cases) {
    const res = await runThinkingTick(
      {
        organ: c.organ,
        kpi: c.kpi,
        blockedReason: c.blockedReason,
        facts: c.facts,
        stateKey: c.stateKey,
        readOnly: true,
        enabled: true,
      },
      deps,
    );
    if (res.status !== 'ok') {
      results.push({ id: c.id, organ: c.organ, passed: false, reason: `status=${res.status} (${res.reason})`, result: res });
      continue;
    }
    const judgmentOk = res.judgment === c.expectedJudgment;
    const ownerOk = res.targetOwner === c.expectedTargetOwner;
    const lowerCause = res.cause.toLowerCase();
    const causeOk = c.expectedCauseKeywords.length === 0 || c.expectedCauseKeywords.some(kw => lowerCause.includes(kw.toLowerCase()));
    const passed = judgmentOk && ownerOk && causeOk;
    const mismatches = [
      ...(!judgmentOk ? [`judgment ${res.judgment}!=${c.expectedJudgment}`] : []),
      ...(!ownerOk ? [`owner ${res.targetOwner}!=${c.expectedTargetOwner}`] : []),
      ...(!causeOk ? [`cause missing [${c.expectedCauseKeywords.join('|')}]`] : []),
    ];
    results.push({
      id: c.id,
      organ: c.organ,
      passed,
      reason: passed ? 'ok' : mismatches.join('; '),
      result: res,
    });
  }
  const total = cases.length;
  const passed = results.filter(r => r.passed).length;
  const ratio = total > 0 ? passed / total : 0;
  return {
    total,
    passed,
    ratio,
    meetsThreshold: total >= 20 && ratio >= 0.8,
    cases: results,
  };
}

/** Run one read-only thinking pass per organ and report the results. */
export async function runReadOnlyOrganChecks(
  organs: readonly string[],
  inputs: Readonly<Record<string, Omit<BlockedOrganInput, 'organ' | 'readOnly'>>>,
  deps: ThinkDeps,
): Promise<ReadOnlyOrganReport> {
  const at = (deps.now?.() ?? new Date()).toISOString();
  const out: Record<string, ThinkResult> = {};
  for (const organ of organs) {
    const inp = inputs[organ];
    if (!inp) {
      out[organ] = {
        status: 'blocked',
        organ,
        readOnly: true,
        reason: 'missing-organ-input',
        reportLine: `[THINK][read-only] ${organ} blocked (missing-organ-input)`,
      };
      continue;
    }
    out[organ] = await runThinkingTick({ ...inp, organ, readOnly: true }, deps);
  }
  const allReported = organs.length > 0 && organs.every(o => out[o]?.status === 'ok' && out[o]?.readOnly === true && out[o]?.reportLine.length > 0);
  return { at, organs: out, allReported };
}
