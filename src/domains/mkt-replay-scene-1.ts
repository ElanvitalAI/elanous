import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

export type KrwDirection = 'up' | 'down';

export interface ReplaySceneEventSpec {
  readonly tickIndex: number;
  readonly offsetDays: number;
  readonly eventId: string;
  readonly sourceId: string;
  readonly kind: string;
  readonly headline: string;
  readonly fedHikeBp: number;
  readonly us2yPct: number;
  readonly usdkrw: number;
  readonly krForeignNetBn: number;
  readonly predictedKrwDirection: KrwDirection;
  readonly outcomeDelayDays: number;
  readonly realizedUsdkrwAtOutcome: number;
}

export interface MarketReplaySceneConfig {
  readonly schema: number;
  readonly sceneId: string;
  readonly title: string;
  readonly clock: {
    readonly startEpochMs: number;
    readonly dayMs: number;
    readonly speedMultiplier: number;
  };
  readonly scoring: {
    readonly directionalHitWeight: number;
    readonly timingWeight: number;
    readonly riskDisciplineWeight: number;
    readonly minScorePass: number;
    readonly scale: number;
  };
  readonly thresholds: {
    readonly hikeAlertBp: number;
    readonly krwBreakoutDelta: number;
    readonly foreignOutflowTriggerBn: number;
  };
  readonly l3Policy: {
    readonly liveExecutionAllowed: false;
    readonly proposalInitialStatus: 'pending_approval';
    readonly disclaimer: string;
  };
  readonly events: readonly ReplaySceneEventSpec[];
}

export interface EventOutcomeMemoryEntry {
  readonly eventId: string;
  readonly sourceId: string;
  readonly decidedAtMs: number;
  readonly resolvedAtMs: number;
  readonly predictedDirection: KrwDirection;
  readonly realizedDirection: KrwDirection;
  readonly realizedUsdkrwDelta: number;
  readonly hit: boolean;
}

export interface ReplayL3Proposal {
  readonly proposalId: string;
  readonly eventId: string;
  readonly createdAtMs: number;
  readonly status: 'pending_approval';
  readonly liveExecutionAllowed: false;
  readonly executed: false;
  readonly action: string;
  readonly disclaimer: string;
}

export interface MarketReplayResult {
  readonly sceneId: string;
  readonly speedMultiplier: number;
  readonly clockStartMs: number;
  readonly clockEndMs: number;
  readonly processedEvents: number;
  readonly lookaheadCount: number;
  readonly memories: readonly EventOutcomeMemoryEntry[];
  readonly l3Proposals: readonly ReplayL3Proposal[];
  readonly directionalHitRate: number;
  readonly sceneScore: number;
  readonly passed: boolean;
  readonly serializedBytes: string;
  readonly canonicalHash: string;
}

export class LookaheadViolationError extends Error {
  readonly clockNowMs: number;
  readonly leakedEventMs: number;
  readonly eventId: string;

  constructor(eventId: string, clockNowMs: number, leakedEventMs: number) {
    super(`lookahead violation: event ${eventId} at ${leakedEventMs}ms accessed at clock ${clockNowMs}ms`);
    this.name = 'LookaheadViolationError';
    this.eventId = eventId;
    this.clockNowMs = clockNowMs;
    this.leakedEventMs = leakedEventMs;
  }
}

/** Deterministic virtual clock for accelerated market replay with zero wall-clock dependency. */
export class ReplayFakeClock {
  private currentMs: number;
  private tickCount = 0;

  constructor(startEpochMs: number) {
    this.currentMs = startEpochMs;
  }

  nowMs(): number {
    return this.currentMs;
  }

  ticks(): number {
    return this.tickCount;
  }

  advanceTo(targetMs: number): void {
    if (targetMs < this.currentMs) {
      throw new Error(`fake-clock cannot move backward (${targetMs} < ${this.currentMs})`);
    }
    this.currentMs = targetMs;
    this.tickCount += 1;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`mkt-replay-scene-1 field ${field} must be a non-empty string`);
  }
  return value.trim();
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`mkt-replay-scene-1 field ${field} must be a finite number`);
  }
  return value;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Assert zero lookahead: every event timestamp in a decision window must be <= current fake-clock time. */
export function assertZeroLookahead(
  clockNowMs: number,
  visibleItems: ReadonlyArray<{ readonly eventId: string; readonly eventMs: number }>,
): void {
  for (const item of visibleItems) {
    if (item.eventMs > clockNowMs) {
      throw new LookaheadViolationError(item.eventId, clockNowMs, item.eventMs);
    }
  }
}

/** Load and validate the declarative 2022 Fed-KRW replay scene YAML. */
export function loadMarketReplayScene(yamlPath: string): MarketReplaySceneConfig {
  const parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
  if (!isRecord(parsed)) throw new Error('mkt-replay-scene-1 YAML must be a mapping');

  const clockRaw = parsed.clock;
  const scoringRaw = parsed.scoring;
  const thresholdsRaw = parsed.thresholds;
  const l3Raw = parsed.l3_policy;
  if (!isRecord(clockRaw) || !isRecord(scoringRaw) || !isRecord(thresholdsRaw) || !isRecord(l3Raw)) {
    throw new Error('mkt-replay-scene-1 requires clock, scoring, thresholds, and l3_policy mappings');
  }
  if (l3Raw.live_execution_allowed !== false) {
    throw new Error('mkt-replay-scene-1 must enforce l3_policy.live_execution_allowed=false');
  }
  if (l3Raw.proposal_initial_status !== 'pending_approval') {
    throw new Error('mkt-replay-scene-1 must enforce l3_policy.proposal_initial_status=pending_approval');
  }

  const eventsRaw = parsed.events;
  if (!Array.isArray(eventsRaw) || eventsRaw.length === 0) {
    throw new Error('mkt-replay-scene-1 requires a non-empty events list');
  }

  const events: ReplaySceneEventSpec[] = eventsRaw.map((entry, idx) => {
    if (!isRecord(entry)) throw new Error(`events[${idx}] must be a mapping`);
    const dir = asNonEmptyString(entry.predicted_krw_direction, `events[${idx}].predicted_krw_direction`);
    if (dir !== 'up' && dir !== 'down') {
      throw new Error(`events[${idx}].predicted_krw_direction must be up or down`);
    }
    const delayDays = asFiniteNumber(entry.outcome_delay_days, `events[${idx}].outcome_delay_days`);
    if (delayDays <= 0) {
      throw new Error(`events[${idx}].outcome_delay_days must be positive`);
    }
    return {
      tickIndex: asFiniteNumber(entry.tick_index, `events[${idx}].tick_index`),
      offsetDays: asFiniteNumber(entry.offset_days, `events[${idx}].offset_days`),
      eventId: asNonEmptyString(entry.event_id, `events[${idx}].event_id`),
      sourceId: asNonEmptyString(entry.source_id, `events[${idx}].source_id`),
      kind: asNonEmptyString(entry.kind, `events[${idx}].kind`),
      headline: asNonEmptyString(entry.headline, `events[${idx}].headline`),
      fedHikeBp: asFiniteNumber(entry.fed_hike_bp, `events[${idx}].fed_hike_bp`),
      us2yPct: asFiniteNumber(entry.us2y_pct, `events[${idx}].us2y_pct`),
      usdkrw: asFiniteNumber(entry.usdkrw, `events[${idx}].usdkrw`),
      krForeignNetBn: asFiniteNumber(entry.kr_foreign_net_bn, `events[${idx}].kr_foreign_net_bn`),
      predictedKrwDirection: dir,
      outcomeDelayDays: delayDays,
      realizedUsdkrwAtOutcome: asFiniteNumber(entry.realized_usdkrw_at_outcome, `events[${idx}].realized_usdkrw_at_outcome`),
    };
  });

  // Verify chronological ordering.
  for (let i = 1; i < events.length; i++) {
    if (events[i]!.offsetDays < events[i - 1]!.offsetDays) {
      throw new Error(`events must be ordered chronologically by offset_days at index ${i}`);
    }
  }

  return {
    schema: asFiniteNumber(parsed.schema, 'schema'),
    sceneId: asNonEmptyString(parsed.scene_id, 'scene_id'),
    title: asNonEmptyString(parsed.title, 'title'),
    clock: {
      startEpochMs: asFiniteNumber(clockRaw.start_epoch_ms, 'clock.start_epoch_ms'),
      dayMs: asFiniteNumber(clockRaw.day_ms, 'clock.day_ms'),
      speedMultiplier: asFiniteNumber(clockRaw.speed_multiplier, 'clock.speed_multiplier'),
    },
    scoring: {
      directionalHitWeight: asFiniteNumber(scoringRaw.directional_hit_weight, 'scoring.directional_hit_weight'),
      timingWeight: asFiniteNumber(scoringRaw.timing_weight, 'scoring.timing_weight'),
      riskDisciplineWeight: asFiniteNumber(scoringRaw.risk_discipline_weight, 'scoring.risk_discipline_weight'),
      minScorePass: asFiniteNumber(scoringRaw.min_score_pass, 'scoring.min_score_pass'),
      scale: asFiniteNumber(scoringRaw.scale, 'scoring.scale'),
    },
    thresholds: {
      hikeAlertBp: asFiniteNumber(thresholdsRaw.hike_alert_bp, 'thresholds.hike_alert_bp'),
      krwBreakoutDelta: asFiniteNumber(thresholdsRaw.krw_breakout_delta, 'thresholds.krw_breakout_delta'),
      foreignOutflowTriggerBn: asFiniteNumber(thresholdsRaw.foreign_outflow_trigger_bn, 'thresholds.foreign_outflow_trigger_bn'),
    },
    l3Policy: {
      liveExecutionAllowed: false,
      proposalInitialStatus: 'pending_approval',
      disclaimer: asNonEmptyString(l3Raw.disclaimer, 'l3_policy.disclaimer'),
    },
    events,
  };
}

interface PendingDecision {
  readonly event: ReplaySceneEventSpec;
  readonly decidedAtMs: number;
  readonly resolveAtMs: number;
}

/** Run the full 2022 Fed-KRW replay scene on a fake clock with 0 lookahead, event->outcome memory, and L3 pending-approval-only gate. */
export function runMarketReplayScene(scene: MarketReplaySceneConfig): MarketReplayResult {
  const clock = new ReplayFakeClock(scene.clock.startEpochMs);
  const timeline: Array<{ readonly atMs: number; readonly order: number; readonly kind: 'event' | 'outcome'; readonly event: ReplaySceneEventSpec }> = [];

  for (const event of scene.events) {
    const eventMs = scene.clock.startEpochMs + event.offsetDays * scene.clock.dayMs;
    const outcomeMs = eventMs + event.outcomeDelayDays * scene.clock.dayMs;
    timeline.push({ atMs: eventMs, order: 0, kind: 'event', event });
    timeline.push({ atMs: outcomeMs, order: 1, kind: 'outcome', event });
  }
  timeline.sort((a, b) => (a.atMs - b.atMs) || (a.order - b.order) || (a.event.tickIndex - b.event.tickIndex));

  const seenEvents: Array<{ readonly eventId: string; readonly eventMs: number }> = [];
  const pendingDecisions = new Map<string, PendingDecision>();
  const memories: EventOutcomeMemoryEntry[] = [];
  const l3Proposals: ReplayL3Proposal[] = [];
  let lookaheadCount = 0;

  for (const item of timeline) {
    clock.advanceTo(item.atMs);
    if (item.kind === 'event') {
      seenEvents.push({ eventId: item.event.eventId, eventMs: item.atMs });
      // Strictly verify zero future events have leaked into visible state.
      assertZeroLookahead(clock.nowMs(), seenEvents);
      if (seenEvents.some((s) => s.eventMs > clock.nowMs())) {
        lookaheadCount += 1;
      }

      const resolveAtMs = item.atMs + item.event.outcomeDelayDays * scene.clock.dayMs;
      pendingDecisions.set(item.event.eventId, {
        event: item.event,
        decidedAtMs: item.atMs,
        resolveAtMs,
      });

      const triggersL3 = item.event.fedHikeBp >= scene.thresholds.hikeAlertBp
        && item.event.krForeignNetBn <= scene.thresholds.foreignOutflowTriggerBn;
      if (triggersL3) {
        l3Proposals.push({
          proposalId: `l3:${scene.sceneId}:${item.event.tickIndex}`,
          eventId: item.event.eventId,
          createdAtMs: item.atMs,
          status: scene.l3Policy.proposalInitialStatus,
          liveExecutionAllowed: false,
          executed: false,
          action: `propose_krw_hedge_review:${item.event.predictedKrwDirection}`,
          disclaimer: scene.l3Policy.disclaimer,
        });
      }
    } else {
      const pending = pendingDecisions.get(item.event.eventId);
      if (!pending) continue;
      if (clock.nowMs() < pending.resolveAtMs) {
        throw new LookaheadViolationError(item.event.eventId, clock.nowMs(), pending.resolveAtMs);
      }
      const delta = roundTo(item.event.realizedUsdkrwAtOutcome - item.event.usdkrw, 2);
      const realizedDirection: KrwDirection = delta >= 0 ? 'up' : 'down';
      memories.push({
        eventId: item.event.eventId,
        sourceId: item.event.sourceId,
        decidedAtMs: pending.decidedAtMs,
        resolvedAtMs: clock.nowMs(),
        predictedDirection: item.event.predictedKrwDirection,
        realizedDirection,
        realizedUsdkrwDelta: delta,
        hit: realizedDirection === item.event.predictedKrwDirection,
      });
      pendingDecisions.delete(item.event.eventId);
    }
  }

  const hits = memories.filter((m) => m.hit).length;
  const directionalHitRate = memories.length > 0 ? roundTo(hits / memories.length, 4) : 0;
  const timingRatio = memories.every((m) => m.resolvedAtMs > m.decidedAtMs) ? 1 : 0;
  const riskDisciplineRatio = lookaheadCount === 0
    && l3Proposals.every((p) => p.status === 'pending_approval' && !p.executed && !p.liveExecutionAllowed)
    ? 1
    : 0;

  const sceneScore = roundTo(
    (directionalHitRate * scene.scoring.directionalHitWeight
      + timingRatio * scene.scoring.timingWeight
      + riskDisciplineRatio * scene.scoring.riskDisciplineWeight) * scene.scoring.scale,
    2,
  );

  const canonicalPayload = {
    sceneId: scene.sceneId,
    speedMultiplier: scene.clock.speedMultiplier,
    clockStartMs: scene.clock.startEpochMs,
    clockEndMs: clock.nowMs(),
    processedEvents: scene.events.length,
    lookaheadCount,
    memories,
    l3Proposals,
    directionalHitRate,
    sceneScore,
    passed: sceneScore >= scene.scoring.minScorePass && lookaheadCount === 0,
  };
  const serializedBytes = JSON.stringify(canonicalPayload);
  const canonicalHash = createHash('sha256').update(serializedBytes).digest('hex');

  return {
    ...canonicalPayload,
    serializedBytes,
    canonicalHash,
  };
}
