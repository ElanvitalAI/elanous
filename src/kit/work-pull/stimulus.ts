// kit/work-pull/stimulus — WORK-STIMULUS-PULL (0.4.1 P0 · 대표 11-29 10:3x Bonabeau·Theraulaz 1998 · stigmergy).
//
// S: 11-29 — 19 hands sat idle because assignment depended on OP turns. Pull doors ranked cells statically without
//    aging stimulus, per-area hand thresholds, skill reinforcement, or automatic supply-hole incident creation.
// C: Under the Bonabeau–Theraulaz response-threshold model, each unclaimed cell emits a stimulus that grows with time
//    (priority × age × board position × unclaimed), each hand has per-area response thresholds (from its seat contract,
//    lowered as it completes work in that area), and idle hands pull any cell with stimulus > threshold directly
//    (reflex arc — 0 OP turns). Sustained high-stimulus unclaimed cells signal supply holes to INCIDENT-ONE-OWNER-CLOCK.
// A: Pure scoring & threshold evaluation here, reading all numbers from graphs/policies/work-pull.yaml (`stimulus:`).
// 세 얼굴: 관측 = StimulusEvaluation (stimulus · threshold · area · responseRatio · stimulated) recorded on work-next rows ·
//          판단 근거 = YAML policy numbers + cell/contract facts (deterministic, 0 LLM) ·
//          수복과 인계 = invalid/missing YAML throws explicitly on load; sustained high-stimulus holes open one incident.
import type { BoardCell } from '../../steward/space/work-next.js';
import { seatTakesCell, type SeatRolesPolicy } from '../seat-area/index.js';

export interface StimulusPriorityWeights {
  readonly P0: number;
  readonly P1: number;
  readonly P2: number;
  readonly default: number;
  readonly [priority: string]: number;
}

export interface StimulusAgePolicy {
  /** Minutes per aging unit (> 0). */
  readonly unitMin: number;
  /** Stimulus growth added per age unit (>= 0). */
  readonly perUnit: number;
  /** Upper bound on age factor (>= 1). */
  readonly maxFactor: number;
}

export interface StimulusBoardPositionPolicy {
  /** Multiplicative decay per board step past the working board (0 <= decay < 1). */
  readonly decayPerBoard: number;
  /** Minimum board position factor (> 0, <= 1). */
  readonly minFactor: number;
  /** Bonus factor for roster-ranked cells: `1 + rosterBonus / (1 + rank)` (>= 0). */
  readonly rosterBonus: number;
}

export interface StimulusThresholdPolicy {
  /** Base response threshold (> 0). */
  readonly base: number;
  /** Initial threshold when the cell matches the hand's declared area (> 0). */
  readonly homeArea: number;
  /** Initial threshold for general/unmatched areas (> 0). */
  readonly generalArea: number;
  /** Threshold reduction per completed cell in that area (> 0 — skill reinforcement). */
  readonly skillStep: number;
  /** Lower bound for effective threshold (> 0, < base). */
  readonly min: number;
}

export interface StimulusSupplyHolePolicy {
  /** Minimum stimulus for an unclaimed cell to qualify as high-stimulus (> 0). */
  readonly minStimulus: number;
  /** Minimum minutes unclaimed before opening a supply-hole incident (> 0). */
  readonly unclaimedMin: number;
  /** Severity passed to kit/incident (e.g. P0 · P1 · P2). */
  readonly severity: string;
  /** Clock minutes for the supply-hole incident (> 0). */
  readonly clockMin: number;
  /** Detector name recorded on the incident. */
  readonly detector: string;
  /** Fallback single named owner when the cell has no coordinator owner. */
  readonly ownerFallback: string;
}

export interface StimulusPolicy {
  readonly enabled: boolean;
  readonly priorityWeight: StimulusPriorityWeights;
  readonly age: StimulusAgePolicy;
  readonly boardPosition: StimulusBoardPositionPolicy;
  readonly unclaimedFactor: number;
  readonly threshold: StimulusThresholdPolicy;
  readonly supplyHole: StimulusSupplyHolePolicy;
}

export interface StimulusScore {
  readonly stimulus: number;
  readonly priorityWeight: number;
  readonly ageMin: number;
  readonly ageFactor: number;
  readonly boardPositionFactor: number;
  readonly unclaimedFactor: number;
}

export interface ThresholdDecision {
  readonly area: string;
  readonly initial: number;
  readonly completions: number;
  readonly effective: number;
  readonly reinforcedBy: number;
}

export interface StimulusEvaluation {
  readonly area: string;
  readonly score: StimulusScore;
  readonly threshold: ThresholdDecision;
  readonly stimulated: boolean;
  /** Monotonic proxy of Bonabeau–Theraulaz T_θ(s) = s^2/(s^2 + θ^2): s / θ. */
  readonly responseRatio: number;
}

const posNum = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`work-pull policy: stimulus.${key} must be a finite number > 0`);
  }
  return v;
};

const nonNegNum = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new Error(`work-pull policy: stimulus.${key} must be a finite number ≥ 0`);
  }
  return v;
};

const nonEmptyWord = (v: unknown, key: string): string => {
  if (typeof v !== 'string' || !v.trim()) {
    throw new Error(`work-pull policy: stimulus.${key} must be a non-empty string`);
  }
  return v.trim();
};

/** Strict parser for the `stimulus:` section of graphs/policies/work-pull.yaml. Fail-closed on bad/missing fields. */
export function parseStimulusPolicy(raw: unknown): StimulusPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('work-pull policy: stimulus must be a mapping');
  }
  const s = raw as Record<string, unknown>;
  const enabled = s.enabled ?? true;
  if (typeof enabled !== 'boolean') {
    throw new Error('work-pull policy: stimulus.enabled must be true or false');
  }

  const pwRaw = s.priority_weight;
  if (!pwRaw || typeof pwRaw !== 'object' || Array.isArray(pwRaw)) {
    throw new Error('work-pull policy: stimulus.priority_weight must be a mapping');
  }
  const pwObj = pwRaw as Record<string, unknown>;
  const weights: Record<string, number> = {};
  for (const [k, v] of Object.entries(pwObj)) {
    weights[k] = posNum(v, `priority_weight.${k}`);
  }
  for (const req of ['P0', 'P1', 'P2', 'default'] as const) {
    if (weights[req] === undefined) {
      throw new Error(`work-pull policy: stimulus.priority_weight.${req} is required`);
    }
  }
  const priorityWeight = weights as StimulusPriorityWeights;

  const ageRaw = s.age as Record<string, unknown> | undefined;
  if (!ageRaw || typeof ageRaw !== 'object' || Array.isArray(ageRaw)) {
    throw new Error('work-pull policy: stimulus.age must be a mapping');
  }
  const unitMin = posNum(ageRaw.unit_min, 'age.unit_min');
  const perUnit = nonNegNum(ageRaw.per_unit, 'age.per_unit');
  const maxFactor = posNum(ageRaw.max_factor, 'age.max_factor');
  if (maxFactor < 1) {
    throw new Error('work-pull policy: stimulus.age.max_factor must be ≥ 1');
  }

  const bpRaw = s.board_position as Record<string, unknown> | undefined;
  if (!bpRaw || typeof bpRaw !== 'object' || Array.isArray(bpRaw)) {
    throw new Error('work-pull policy: stimulus.board_position must be a mapping');
  }
  const decayPerBoard = nonNegNum(bpRaw.decay_per_board, 'board_position.decay_per_board');
  if (decayPerBoard >= 1) {
    throw new Error('work-pull policy: stimulus.board_position.decay_per_board must be < 1');
  }
  const minFactor = posNum(bpRaw.min_factor, 'board_position.min_factor');
  if (minFactor > 1) {
    throw new Error('work-pull policy: stimulus.board_position.min_factor must be ≤ 1');
  }
  const rosterBonus = nonNegNum(bpRaw.roster_bonus, 'board_position.roster_bonus');

  const unclaimedFactor = posNum(s.unclaimed_factor, 'unclaimed_factor');

  const thRaw = s.threshold as Record<string, unknown> | undefined;
  if (!thRaw || typeof thRaw !== 'object' || Array.isArray(thRaw)) {
    throw new Error('work-pull policy: stimulus.threshold must be a mapping');
  }
  const base = posNum(thRaw.base, 'threshold.base');
  const homeArea = posNum(thRaw.home_area, 'threshold.home_area');
  const generalArea = posNum(thRaw.general_area, 'threshold.general_area');
  const skillStep = posNum(thRaw.skill_step, 'threshold.skill_step');
  const min = posNum(thRaw.min, 'threshold.min');
  if (min >= base || min >= homeArea || min >= generalArea) {
    throw new Error('work-pull policy: stimulus.threshold.min must be strictly less than base, home_area, and general_area');
  }

  const shRaw = s.supply_hole as Record<string, unknown> | undefined;
  if (!shRaw || typeof shRaw !== 'object' || Array.isArray(shRaw)) {
    throw new Error('work-pull policy: stimulus.supply_hole must be a mapping');
  }
  const minStimulus = posNum(shRaw.min_stimulus, 'supply_hole.min_stimulus');
  const unclaimedMin = posNum(shRaw.unclaimed_min, 'supply_hole.unclaimed_min');
  const severity = nonEmptyWord(shRaw.severity, 'supply_hole.severity');
  const clockMin = posNum(shRaw.clock_min, 'supply_hole.clock_min');
  const detector = nonEmptyWord(shRaw.detector, 'supply_hole.detector').toUpperCase();
  const ownerFallback = nonEmptyWord(shRaw.owner_fallback, 'supply_hole.owner_fallback').toUpperCase();

  return {
    enabled,
    priorityWeight,
    age: { unitMin, perUnit, maxFactor },
    boardPosition: { decayPerBoard, minFactor, rosterBonus },
    unclaimedFactor,
    threshold: { base, homeArea, generalArea, skillStep, min },
    supplyHole: { minStimulus, unclaimedMin, severity, clockMin, detector, ownerFallback },
  };
}

/**
 * Derive a deterministic area key (UPPERCASE) for a cell from structured metadata:
 *   1. First declared seat-roles area rule matching the cell (e.g. MK · UX)
 *   2. Cell ID namespace prefix before `-` (e.g. WORK · ELS · LAND · SPECIAL)
 *   3. Coordinator owner (e.g. TC · OP · JUD) when `isCoordinator` confirms it and no prefix exists
 *   4. Fallback `GENERAL`
 */
export function cellAreaOf(
  cell: Pick<BoardCell, 'id' | 'title' | 'owner' | 'doneCriterion'>,
  opts: { isCoordinator?: (seat: string) => boolean; seatRoles?: SeatRolesPolicy } = {},
): string {
  if (opts.seatRoles) {
    for (const entry of opts.seatRoles.seats) {
      if (!entry.rule.areas) continue;
      const fit = seatTakesCell(entry.key, {
        id: cell.id,
        title: cell.title,
        ...(cell.owner ? { owner: cell.owner } : {}),
        ...(cell.doneCriterion ? { doneCriterion: cell.doneCriterion } : {}),
      }, opts.seatRoles);
      if (fit.ok && fit.area) return entry.key.replace(/\*+$/u, '').toUpperCase() || 'GENERAL';
    }
  }
  const dash = cell.id.indexOf('-');
  if (dash > 0) {
    const prefix = cell.id.slice(0, dash).trim().toUpperCase();
    if (/^[A-Z][A-Z0-9_]{0,23}$/u.test(prefix)) return prefix;
  }
  const owner = (cell.owner ?? '').split('/')[0]!.trim().toUpperCase();
  if (owner && owner !== '-' && owner !== 'NONE' && opts.isCoordinator?.(owner)) {
    return owner;
  }
  return 'GENERAL';
}

/**
 * Compute cell stimulus under Bonabeau–Theraulaz (1998):
 *   stimulus = priorityWeight × ageFactor × boardPositionFactor × unclaimedFactor
 * Grows monotonically with unclaimed age up to `age.maxFactor`; drops to 0 when claimed/held.
 */
export function cellStimulus(
  cell: Pick<BoardCell, 'priority' | 'updatedAt'>,
  input: { nowMs: number; boardIndex?: number; rosterRank?: number; unclaimed?: boolean },
  policy: StimulusPolicy,
): StimulusScore {
  const priorityWeight = (cell.priority ? policy.priorityWeight[cell.priority] : undefined) ?? policy.priorityWeight.default;
  const updatedMs = Date.parse(cell.updatedAt);
  const ageMin = Number.isFinite(updatedMs) ? Math.max(0, (input.nowMs - updatedMs) / 60_000) : 0;
  const ageFactor = Math.min(policy.age.maxFactor, 1 + (ageMin / policy.age.unitMin) * policy.age.perUnit);
  const boardIdx = Math.max(0, input.boardIndex ?? 0);
  const boardFactor = Math.max(policy.boardPosition.minFactor, 1 - boardIdx * policy.boardPosition.decayPerBoard);
  const rank = input.rosterRank;
  const rosterFactor = rank !== undefined && Number.isFinite(rank) && rank >= 0
    ? 1 + policy.boardPosition.rosterBonus / (1 + rank)
    : 1;
  const boardPositionFactor = boardFactor * rosterFactor;
  const unclaimedFactor = input.unclaimed === false ? 0 : policy.unclaimedFactor;
  const stimulus = priorityWeight * ageFactor * boardPositionFactor * unclaimedFactor;
  return { stimulus, priorityWeight, ageMin, ageFactor, boardPositionFactor, unclaimedFactor };
}

/**
 * Compute a hand's effective response threshold for `area`:
 *   initial = contractThresholds[area] ?? contractThresholds['*'] ?? (areaMatch ? homeArea : generalArea)
 *   effective = max(min, initial - completions * skillStep)
 */
export function handThreshold(
  input: {
    readonly seat: string;
    readonly area: string;
    readonly completions: number;
    readonly areaMatch?: boolean;
    readonly contractThresholds?: Readonly<Record<string, number>>;
  },
  policy: StimulusPolicy,
): ThresholdDecision {
  const area = input.area.trim().toUpperCase() || 'GENERAL';
  const map = input.contractThresholds;
  const explicit = map
    ? (typeof map[area] === 'number' && Number.isFinite(map[area]) && map[area]! > 0
      ? map[area]!
      : typeof map['*'] === 'number' && Number.isFinite(map['*']) && map['*']! > 0
        ? map['*']!
        : undefined)
    : undefined;
  const initial = explicit ?? (input.areaMatch ? policy.threshold.homeArea : policy.threshold.generalArea);
  const completions = Math.max(0, Math.floor(Number.isFinite(input.completions) ? input.completions : 0));
  const effective = Math.max(policy.threshold.min, initial - completions * policy.threshold.skillStep);
  return { area, initial, completions, effective, reinforcedBy: Math.max(0, initial - effective) };
}

/** Full stimulus-vs-threshold evaluation for one (hand, cell) pair. */
export function evaluateStimulus(
  cell: Pick<BoardCell, 'id' | 'title' | 'owner' | 'priority' | 'doneCriterion' | 'updatedAt'>,
  input: {
    readonly seat: string;
    readonly nowMs: number;
    readonly boardIndex?: number;
    readonly rosterRank?: number;
    readonly unclaimed?: boolean;
    readonly area?: string;
    readonly areaMatch?: boolean;
    readonly completions?: number;
    readonly contractThresholds?: Readonly<Record<string, number>>;
    readonly isCoordinator?: (seat: string) => boolean;
    readonly seatRoles?: SeatRolesPolicy;
  },
  policy: StimulusPolicy,
): StimulusEvaluation {
  const area = input.area ?? cellAreaOf(cell, {
    ...(input.isCoordinator ? { isCoordinator: input.isCoordinator } : {}),
    ...(input.seatRoles ? { seatRoles: input.seatRoles } : {}),
  });
  const score = cellStimulus(cell, {
    nowMs: input.nowMs,
    ...(input.boardIndex !== undefined ? { boardIndex: input.boardIndex } : {}),
    ...(input.rosterRank !== undefined ? { rosterRank: input.rosterRank } : {}),
    ...(input.unclaimed !== undefined ? { unclaimed: input.unclaimed } : {}),
  }, policy);
  const threshold = handThreshold({
    seat: input.seat,
    area,
    completions: input.completions ?? 0,
    ...(input.areaMatch !== undefined ? { areaMatch: input.areaMatch } : {}),
    ...(input.contractThresholds ? { contractThresholds: input.contractThresholds } : {}),
  }, policy);
  const stimulated = score.stimulus > threshold.effective;
  const responseRatio = threshold.effective > 0 ? score.stimulus / threshold.effective : Number.POSITIVE_INFINITY;
  return { area, score, threshold, stimulated, responseRatio };
}
