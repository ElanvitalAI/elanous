// LOOP-VOICE-SUPER-TURNS (0.4.3 P2 · #41273 follow-up):
// Reads `uses.loop-voice.{grades, agents, super_turns_factor}` from the LLM policy pack
// (`graphs/policies/llm/uses.yaml` via `loadLlmPack`) and multiplies both `voice.per_hour_max`
// and `budget.llm_turns_per_hour` by `super_turns_factor` for top-grade (`super`) loop agents.
// Zero hardcoded factor/model numbers in TS; fail-closed to factor 1 when policy is absent or malformed;
// a configured budget of 0 (voice off / deterministic only) always remains 0.
import { composeLoopVoice, loadLlmPack } from '../kit/resource-facts/llm-pack.js';

export interface SuperTurnsPolicy {
  readonly superTurnsFactor: number;
  readonly grades: Readonly<Record<string, readonly unknown[]>>;
  readonly agents: Readonly<Record<string, string>>;
}

function emptySuperTurnsPolicy(): SuperTurnsPolicy {
  return { superTurnsFactor: 1, grades: {}, agents: {} };
}

/** Agent id aliases matching loop-agent directory ids to uses.yaml loop-voice.agents keys. */
const AGENT_ALIASES: Readonly<Record<string, string>> = {
  'steward-mail': 'cos',
  'hand-steward': 'dsp',
  'jud': 'judge-butler',
};

/** Pure: parse `uses.loop-voice` row into super-turns multiplier policy (fail-closed to factor 1). */
export function parseSuperTurnsPolicy(row: unknown): SuperTurnsPolicy {
  if (!row || typeof row !== 'object') return emptySuperTurnsPolicy();
  const r = row as { super_turns_factor?: unknown; grades?: unknown; agents?: unknown };
  const rawFactor = typeof r.super_turns_factor === 'number' && Number.isFinite(r.super_turns_factor) && r.super_turns_factor > 0
    ? r.super_turns_factor
    : 1;
  const grades: Record<string, readonly unknown[]> = {};
  if (r.grades && typeof r.grades === 'object' && !Array.isArray(r.grades)) {
    for (const [k, v] of Object.entries(r.grades as Record<string, unknown>)) {
      if (Array.isArray(v)) grades[k.trim().toLowerCase()] = v;
    }
  }
  const agents: Record<string, string> = {};
  if (r.agents && typeof r.agents === 'object' && !Array.isArray(r.agents)) {
    for (const [k, v] of Object.entries(r.agents as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) agents[k.trim().toLowerCase()] = v.trim().toLowerCase();
    }
  }
  return { superTurnsFactor: rawFactor, grades, agents };
}

/** Live policy reader from `graphs/policies/llm/uses.yaml` (`uses.loop-voice`); fail-closed to factor 1. */
export function loadSuperTurnsPolicy(): SuperTurnsPolicy {
  try {
    const raw = loadLlmPack().raw;
    // ROLE-MODEL-TIERS-MIX: the agents table is derived from roles.yaml (composeLoopVoice) — one place.
    return parseSuperTurnsPolicy(raw ? composeLoopVoice(raw) : undefined);
  } catch {
    return emptySuperTurnsPolicy();
  }
}

/** Pure: effective voice grade for one agent (`voice.model` grade override wins, else `uses.loop-voice.agents`). */
export function voiceGradeFor(
  agentId: string,
  opts: { readonly address?: string | null; readonly voiceModel?: string | null; readonly policy?: SuperTurnsPolicy } = {},
): string | null {
  const policy = opts.policy ?? loadSuperTurnsPolicy();
  const override = opts.voiceModel?.trim().toLowerCase();
  if (override && (override === 'super' || Object.hasOwn(policy.grades, override))) return override;
  const keys = [
    agentId.trim().toLowerCase(),
    AGENT_ALIASES[agentId.trim().toLowerCase()],
    opts.address?.trim().toLowerCase(),
    opts.address ? AGENT_ALIASES[opts.address.trim().toLowerCase()] : undefined,
  ].filter((k): k is string => Boolean(k));
  for (const key of keys) {
    const grade = policy.agents[key];
    if (grade) return grade;
  }
  return null;
}

/** Pure: turn budget multiplier for one agent (`super_turns_factor` for top grade `super`, else `1`). */
export function superTurnsFactorFor(
  agentId: string,
  opts: { readonly address?: string | null; readonly voiceModel?: string | null; readonly policy?: SuperTurnsPolicy } = {},
): number {
  const policy = opts.policy ?? loadSuperTurnsPolicy();
  const grade = voiceGradeFor(agentId, { ...opts, policy });
  if (grade !== 'super') return 1;
  return Number.isFinite(policy.superTurnsFactor) && policy.superTurnsFactor > 0 ? policy.superTurnsFactor : 1;
}

/** Pure: scale a positive hourly turn ceiling by `factor` (0 or negative stays 0 — never enables a disabled budget). */
export function scaleHourlyTurnBudget(basePerHour: number, factor: number): number {
  if (!Number.isFinite(basePerHour) || basePerHour <= 0) return 0;
  if (!Number.isFinite(factor) || factor <= 0) return Math.floor(basePerHour);
  return Math.max(0, Math.round(basePerHour * factor));
}

/** Effective hourly voice turn ceiling (`voice.per_hour_max × super_turns_factor` for `super` agents). */
export function effectiveVoicePerHourMax(
  agentId: string,
  basePerHourMax: number,
  opts: { readonly address?: string | null; readonly voiceModel?: string | null; readonly policy?: SuperTurnsPolicy } = {},
): number {
  return scaleHourlyTurnBudget(basePerHourMax, superTurnsFactorFor(agentId, opts));
}

/** Effective hourly smart-plan LLM turn ceiling (`budget.llm_turns_per_hour × super_turns_factor` for `super` agents). */
export function effectiveLlmTurnsPerHour(
  agentId: string,
  baseLlmTurnsPerHour: number,
  opts: { readonly address?: string | null; readonly voiceModel?: string | null; readonly policy?: SuperTurnsPolicy } = {},
): number {
  return scaleHourlyTurnBudget(baseLlmTurnsPerHour, superTurnsFactorFor(agentId, opts));
}
