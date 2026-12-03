/**
 * FAMILY-SPLIT-DROP (0.4.7 · P1) — unified tool-loop policy loader and resolver.
 *
 * Replaces hardcoded positive family-name allowlists with design-driven exemption:
 * - Seat turns use one unified policy across measured families: maxTurns=400, repeat stop=12,
 *   no forced exploration synthesis, inspect-budget exempt, and no per-family discipline split.
 * - Member chat uses maxTurns=24 (forbids cap 12, whose maxTurns-2 synthesis window prematurely
 *   truncates 16-turn tasks).
 * - Only explicitly unmeasured families (`gemini`, `local`) retain legacy taming until measured.
 * - Protocol-required provider wire guards (`anthropic-tool-name`, `gemini-wire-schema`,
 *   `tool-name-charset`) remain strictly intact.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type ProviderRequiredGuard = 'anthropic-tool-name' | 'gemini-wire-schema' | 'tool-name-charset';

export interface FamilyToolPolicy {
  readonly version: number;
  readonly seatTurn: {
    readonly maxTurns: number;
    readonly repeatStopThreshold: number;
    readonly explorationForcedSynthesis: boolean;
    readonly inspectBudgetExempt: boolean;
    readonly dropMeasuredFamilyDiscipline: boolean;
  };
  readonly memberChat: {
    readonly maxTurns: number;
    readonly finalSynthesisWindow: number;
    readonly forbiddenCap: number;
  };
  readonly tamingPolicy: {
    readonly defaultExempt: boolean;
    readonly unmeasuredTamedFamilies: readonly string[];
  };
  readonly providerRequiredGuards: readonly ProviderRequiredGuard[];
}

export interface UnifiedTurnPolicyRequest {
  readonly mode: 'seat' | 'member-chat' | 'general';
  readonly modelFamily?: string;
  readonly requestedMaxTurns?: number;
  readonly explicitExplorationFlag?: boolean;
  readonly policy?: FamilyToolPolicy;
}

export interface UnifiedTurnPolicyDecision {
  readonly mode: 'seat' | 'member-chat' | 'general';
  readonly maxTurns: number;
  readonly repeatStopThreshold: number | null;
  readonly finalSynthesisStartTurn: number | null;
  readonly explorationExempt: boolean;
  readonly inspectBudgetExempt: boolean;
  readonly injectFamilyDiscipline: boolean;
  readonly tamingRetained: boolean;
}

const REPO_ROOT = resolve(import.meta.dir, '..', '..');
const DEFAULT_POLICY_PATH = join(REPO_ROOT, 'graphs', 'policies', 'family-tool-policy.yaml');
const REQUIRED_PROVIDER_GUARDS: readonly ProviderRequiredGuard[] = [
  'anthropic-tool-name',
  'gemini-wire-schema',
  'tool-name-charset',
];

let cachedPolicy: FamilyToolPolicy | null = null;

function assertPositiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`family-tool-policy: ${label} must be a positive integer`);
  }
  return value;
}

/** Load and validate `graphs/policies/family-tool-policy.yaml` (fail-closed). */
export function loadFamilyToolPolicy(policyPath: string = DEFAULT_POLICY_PATH): FamilyToolPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error(`malformed family-tool-policy YAML: ${policyPath}`);

  const seat = raw.seat_turn as Record<string, unknown> | undefined;
  const member = raw.member_chat as Record<string, unknown> | undefined;
  const taming = raw.taming_policy as Record<string, unknown> | undefined;
  if (!seat || !member || !taming) throw new Error(`missing required sections in ${policyPath}`);

  const seatMax = assertPositiveInt(seat.max_turns, 'seat_turn.max_turns');
  const repeatStop = assertPositiveInt(seat.repeat_stop_threshold, 'seat_turn.repeat_stop_threshold');
  const memberMax = assertPositiveInt(member.max_turns, 'member_chat.max_turns');
  const synthWin = assertPositiveInt(member.final_synthesis_window, 'member_chat.final_synthesis_window');
  const forbiddenCap = assertPositiveInt(member.forbidden_cap, 'member_chat.forbidden_cap');

  if (memberMax === forbiddenCap) {
    throw new Error(`family-tool-policy: member_chat.max_turns cannot equal forbidden cap ${forbiddenCap}`);
  }
  if (memberMax - synthWin <= forbiddenCap - synthWin) {
    throw new Error(`family-tool-policy: member_chat synthesis window (${memberMax - synthWin}) must exceed forbidden cap window`);
  }

  const unmeasured = Array.isArray(taming.unmeasured_tamed_families)
    ? taming.unmeasured_tamed_families.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
    : [];
  if (!unmeasured.includes('gemini') || !unmeasured.includes('local')) {
    throw new Error('family-tool-policy: unmeasured_tamed_families must retain gemini and local until measured');
  }

  const guards = Array.isArray(raw.provider_required_guards)
    ? (raw.provider_required_guards.map(String) as ProviderRequiredGuard[])
    : [];
  for (const req of REQUIRED_PROVIDER_GUARDS) {
    if (!guards.includes(req)) {
      throw new Error(`family-tool-policy: missing provider_required_guard "${req}"`);
    }
  }

  return {
    version: assertPositiveInt(raw.version, 'version'),
    seatTurn: {
      maxTurns: seatMax,
      repeatStopThreshold: repeatStop,
      explorationForcedSynthesis: seat.exploration_forced_synthesis === true,
      inspectBudgetExempt: seat.inspect_budget_exempt !== false,
      dropMeasuredFamilyDiscipline: seat.drop_measured_family_discipline !== false,
    },
    memberChat: {
      maxTurns: memberMax,
      finalSynthesisWindow: synthWin,
      forbiddenCap,
    },
    tamingPolicy: {
      defaultExempt: taming.default_exempt !== false,
      unmeasuredTamedFamilies: unmeasured,
    },
    providerRequiredGuards: guards,
  };
}

export function defaultFamilyToolPolicy(): FamilyToolPolicy {
  cachedPolicy ??= loadFamilyToolPolicy();
  return cachedPolicy;
}

/**
 * Design-driven taming predicate (replaces hardcoded frontier family allowlists):
 * returns true ONLY for explicitly unmeasured families (`gemini`, `local`).
 * Measured families (`claude`, `codex`, `grok`, `gpt`, `open-weight`, `other`) are exempt by design.
 */
export function isUnmeasuredTamedFamily(
  modelFamily: string | undefined,
  policy: FamilyToolPolicy = defaultFamilyToolPolicy(),
): boolean {
  if (!modelFamily) return false;
  return policy.tamingPolicy.unmeasuredTamedFamilies.includes(modelFamily.trim().toLowerCase());
}

/** Reject or guard against the forbidden 12-turn cap whose maxTurns-2 synthesis window cuts off 16-turn tasks. */
export function assertNoForbiddenCap12(
  cap: number,
  context: string,
  policy: FamilyToolPolicy = defaultFamilyToolPolicy(),
): void {
  if (cap === policy.memberChat.forbiddenCap) {
    throw new Error(`forbidden turn cap ${cap} in ${context}: synthesis window (${cap - policy.memberChat.finalSynthesisWindow}) truncates multi-step turns; use ${policy.memberChat.maxTurns}`);
  }
}

/** Resolve unified turn policy for seat turns, member chat, or general tool loops. */
export function resolveUnifiedTurnPolicy(req: UnifiedTurnPolicyRequest): UnifiedTurnPolicyDecision {
  const policy = req.policy ?? defaultFamilyToolPolicy();
  const tamed = isUnmeasuredTamedFamily(req.modelFamily, policy);

  if (req.mode === 'seat') {
    const maxTurns = req.requestedMaxTurns ?? policy.seatTurn.maxTurns;
    assertNoForbiddenCap12(maxTurns, 'seat-turn', policy);
    return {
      mode: 'seat',
      maxTurns,
      repeatStopThreshold: policy.seatTurn.repeatStopThreshold,
      finalSynthesisStartTurn: null,
      explorationExempt: !policy.seatTurn.explorationForcedSynthesis,
      inspectBudgetExempt: policy.seatTurn.inspectBudgetExempt,
      injectFamilyDiscipline: policy.seatTurn.dropMeasuredFamilyDiscipline ? tamed : true,
      tamingRetained: tamed,
    };
  }

  if (req.mode === 'member-chat') {
    const requested = req.requestedMaxTurns;
    const maxTurns = requested === undefined || requested === policy.memberChat.forbiddenCap
      ? policy.memberChat.maxTurns
      : requested;
    return {
      mode: 'member-chat',
      maxTurns,
      repeatStopThreshold: null,
      finalSynthesisStartTurn: Math.max(1, maxTurns - policy.memberChat.finalSynthesisWindow),
      explorationExempt: policy.tamingPolicy.defaultExempt && !tamed && req.explicitExplorationFlag !== true,
      inspectBudgetExempt: policy.tamingPolicy.defaultExempt && !tamed,
      injectFamilyDiscipline: tamed,
      tamingRetained: tamed,
    };
  }

  // General mode: design-driven exemption for non-tamed families unless explicitly opted into exploration flag.
  const maxTurns = req.requestedMaxTurns ?? policy.memberChat.maxTurns;
  return {
    mode: 'general',
    maxTurns,
    repeatStopThreshold: null,
    finalSynthesisStartTurn: Number.isFinite(maxTurns) ? Math.max(1, maxTurns - policy.memberChat.finalSynthesisWindow) : null,
    explorationExempt: policy.tamingPolicy.defaultExempt && !tamed && req.explicitExplorationFlag !== true,
    inspectBudgetExempt: policy.tamingPolicy.defaultExempt && !tamed,
    injectFamilyDiscipline: true,
    tamingRetained: tamed,
  };
}
