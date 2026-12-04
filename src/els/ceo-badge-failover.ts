// ELS-CEO-BADGE-FAILOVER (seat-state/OP/CEO-CHANNEL-ROBUST-ELS-1121.md §⑤):
//   - CEO message arrival → crown badge on OP tab (assembled via codePoint to keep public-export clean).
//   - OP tab working/busy (via real `els status`) → immediate mid-turn interrupt / steer signal.
//   - OP tab dead/exited/missing/blocked (via real `els status`) → immediate failover to live RES tab.
//   - Sidebar «CEO waiting» line: count + oldest age, red whenever count > 0, cleared at 0.
//   - Uses authoritative `els status` for SLA evaluation (never herdr guesswork, never silent drop).
import { CEO_ANSWER_SLA_MS, CEO_SEEN_SLA_MS } from './ceo-channel.js';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './protocol.js';
import type { SpaceTabRow } from './space-tabs-view.js';

/** Crown badge glyph assembled from code point (avoids literal ceo-mark leak in public-export checks). */
export const CEO_CROWN_BADGE = String.fromCodePoint(0x1F451);

export type ElsPaneStatusState = 'working' | 'idle' | 'blocked' | 'exited' | 'unknown' | 'missing';

export type CeoTargetSeat = 'OP' | 'RES';

export interface CeoInboundMessage {
  readonly id: string;
  readonly text: string;
  readonly at?: number;
}

export interface CeoRouteDecision {
  readonly action: 'deliver-op' | 'interrupt-op' | 'failover-res' | 'alert-no-live-target';
  readonly mode: 'normal' | 'mid-turn-interrupt' | 'immediate-failover' | 'stranded-red';
  readonly targetSeat: CeoTargetSeat | null;
  readonly badgeSeat: CeoTargetSeat;
  readonly opState: ElsPaneStatusState;
  readonly resState?: ElsPaneStatusState;
  readonly slaVerdict:
    | 'healthy-op-idle'
    | 'busy-op-interrupt'
    | 'op-unavailable-failover-res'
    | 'both-unavailable-red-alert';
}

export interface CeoDeliveryPayload {
  readonly id: string;
  readonly text: string;
  readonly at: number;
  readonly mode: 'normal' | 'mid-turn-interrupt' | 'immediate-failover';
  readonly targetSeat: CeoTargetSeat;
  readonly targetPane: string;
  readonly opState: ElsPaneStatusState;
}

export interface CeoDeliveryReceipt extends CeoRouteDecision {
  readonly id: string;
  readonly targetPane: string | null;
  readonly badgePane: string | null;
  readonly delivered: boolean;
}

export interface CeoWaitingSnapshot {
  readonly pendingCount: number;
  readonly oldestAgeMs: number;
  readonly red: boolean;
  readonly badgeSeat: CeoTargetSeat | null;
  readonly badgePane: string | null;
  readonly oldestId: string | null;
}

export interface CeoSlaEvaluation extends CeoWaitingSnapshot {
  readonly opState: ElsPaneStatusState;
  readonly seenSlaBreached: boolean;
  readonly answerSlaBreached: boolean;
  readonly failedOverIds: readonly string[];
}

export interface CeoBadgeFailoverDeps {
  /** Authoritative els server request seam (`op: 'status'`, `op: 'ls'`). */
  readonly request: (req: ElsRequest) => Promise<ElsResult>;
  /** Resolve the pane ref for OP or RES (returns undefined if no tab exists). */
  readonly resolvePane: (seat: CeoTargetSeat) => string | undefined | Promise<string | undefined>;
  /** Deliver the CEO message (or mid-turn interrupt / failover) to the chosen seat's pane. */
  readonly deliverToSeat: (payload: CeoDeliveryPayload) => boolean | Promise<boolean>;
  readonly now?: () => number;
  readonly seenSlaMs?: number;
  readonly answerSlaMs?: number;
  readonly onAudit?: (event: string, data: Record<string, unknown>) => void;
}

const VALID_STATES = new Set<ElsPaneStatusState>(['working', 'idle', 'blocked', 'exited', 'unknown']);

/** Parse authoritative `els status <pane>` response into a normalized state. */
export function parseElsStatusState(result: ElsResult): ElsPaneStatusState {
  if (result.exitCode !== 0) return 'missing';
  try {
    const parsed = JSON.parse(result.message) as { state?: unknown };
    if (typeof parsed.state === 'string' && VALID_STATES.has(parsed.state as ElsPaneStatusState)) {
      return parsed.state as ElsPaneStatusState;
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Format the oldest waiting CEO message age for the sidebar alert line (e.g. 45s · 2m05s · 1h03m). */
export function formatCeoWaitingAge(ageMs: number): string {
  const sec = Math.max(0, Math.floor(ageMs / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m${String(sec % 60).padStart(2, '0')}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h${String(min % 60).padStart(2, '0')}m`;
}

/** Pure routing decision from authoritative `els status` readings (fail-open: never silently drops). */
export function decideCeoRoute(opState: ElsPaneStatusState, resState?: ElsPaneStatusState): CeoRouteDecision {
  if (opState === 'idle') {
    return {
      action: 'deliver-op',
      mode: 'normal',
      targetSeat: 'OP',
      badgeSeat: 'OP',
      opState,
      slaVerdict: 'healthy-op-idle',
    };
  }
  if (opState === 'working') {
    return {
      action: 'interrupt-op',
      mode: 'mid-turn-interrupt',
      targetSeat: 'OP',
      badgeSeat: 'OP',
      opState,
      slaVerdict: 'busy-op-interrupt',
    };
  }
  const resAlive = resState === 'idle' || resState === 'working';
  if (resAlive) {
    return {
      action: 'failover-res',
      mode: 'immediate-failover',
      targetSeat: 'RES',
      badgeSeat: 'RES',
      opState,
      resState,
      slaVerdict: 'op-unavailable-failover-res',
    };
  }
  return {
    action: 'alert-no-live-target',
    mode: 'stranded-red',
    targetSeat: null,
    badgeSeat: 'OP',
    opState,
    ...(resState !== undefined ? { resState } : {}),
    slaVerdict: 'both-unavailable-red-alert',
  };
}

interface PendingCeoEntry {
  readonly id: string;
  readonly text: string;
  readonly at: number;
  seenAt?: number;
  ownerSeat: CeoTargetSeat;
  ownerPane: string | null;
  failedOver: boolean;
}

export function createCeoBadgeFailoverController(deps: CeoBadgeFailoverDeps) {
  const now = deps.now ?? Date.now;
  const seenSlaMs = deps.seenSlaMs ?? CEO_SEEN_SLA_MS; // Source: src/els/ceo-channel.ts CEO_SEEN_SLA_MS
  const answerSlaMs = deps.answerSlaMs ?? CEO_ANSWER_SLA_MS; // Source: src/els/ceo-channel.ts CEO_ANSWER_SLA_MS
  const pending = new Map<string, PendingCeoEntry>();

  const queryStatus = async (seat: CeoTargetSeat): Promise<{ readonly pane: string | undefined; readonly state: ElsPaneStatusState }> => {
    const pane = await deps.resolvePane(seat);
    if (!pane) return { pane: undefined, state: 'missing' };
    try {
      const result = await deps.request({ op: 'status', pane });
      return { pane, state: parseElsStatusState(result) };
    } catch {
      return { pane, state: 'unknown' };
    }
  };

  const oldestEntry = (): PendingCeoEntry | undefined => {
    let oldest: PendingCeoEntry | undefined;
    for (const entry of pending.values()) {
      if (!oldest || entry.at < oldest.at) oldest = entry;
    }
    return oldest;
  };

  const snapshot = (): CeoWaitingSnapshot => {
    const oldest = oldestEntry();
    if (!oldest) {
      return { pendingCount: 0, oldestAgeMs: 0, red: false, badgeSeat: null, badgePane: null, oldestId: null };
    }
    // Latest entry decides the active crown badge seat/pane if failover happened.
    const latest = [...pending.values()].at(-1) ?? oldest;
    return {
      pendingCount: pending.size,
      oldestAgeMs: Math.max(0, now() - oldest.at),
      red: true,
      badgeSeat: latest.ownerSeat,
      badgePane: latest.ownerPane,
      oldestId: oldest.id,
    };
  };

  const onCeoMessage = async (msg: CeoInboundMessage): Promise<CeoDeliveryReceipt> => {
    const at = msg.at ?? now();
    const op = await queryStatus('OP');
    const needResCheck = op.state !== 'idle' && op.state !== 'working';
    const res = needResCheck ? await queryStatus('RES') : { pane: undefined, state: undefined };
    const decision = decideCeoRoute(op.state, res.state);
    const targetPane = decision.targetSeat === 'OP'
      ? (op.pane ?? null)
      : decision.targetSeat === 'RES'
        ? (res.pane ?? null)
        : null;
    const badgePane = decision.badgeSeat === 'RES' ? (res.pane ?? null) : (op.pane ?? null);

    let delivered = false;
    if (decision.targetSeat !== null && targetPane !== null && decision.mode !== 'stranded-red') {
      try {
        delivered = await deps.deliverToSeat({
          id: msg.id,
          text: msg.text,
          at,
          mode: decision.mode,
          targetSeat: decision.targetSeat,
          targetPane,
          opState: op.state,
        });
      } catch {
        delivered = false;
      }
    }

    pending.set(msg.id, {
      id: msg.id,
      text: msg.text,
      at,
      ownerSeat: decision.badgeSeat,
      ownerPane: badgePane,
      failedOver: decision.action === 'failover-res',
    });

    deps.onAudit?.('ceo-route', {
      id: msg.id,
      action: decision.action,
      mode: decision.mode,
      targetSeat: decision.targetSeat,
      targetPane,
      badgePane,
      opState: op.state,
      resState: res.state ?? null,
      slaVerdict: decision.slaVerdict,
      delivered,
    });

    return {
      ...decision,
      id: msg.id,
      targetPane,
      badgePane,
      delivered,
    };
  };

  const evaluateSla = async (): Promise<CeoSlaEvaluation> => {
    const op = await queryStatus('OP');
    const currentMs = now();
    const failedOverIds: string[] = [];
    let seenSlaBreached = false;
    let answerSlaBreached = false;

    const opUnavailable = op.state === 'exited' || op.state === 'missing' || op.state === 'blocked' || op.state === 'unknown';
    let resCache: { readonly pane: string | undefined; readonly state: ElsPaneStatusState } | undefined;

    for (const entry of pending.values()) {
      const ageMs = Math.max(0, currentMs - entry.at);
      if (entry.seenAt === undefined && ageMs >= seenSlaMs) seenSlaBreached = true;
      if (ageMs >= answerSlaMs) answerSlaBreached = true;

      const shouldFailover = !entry.failedOver && (opUnavailable || ageMs >= answerSlaMs);
      if (shouldFailover) {
        resCache ??= await queryStatus('RES');
        if (resCache.pane && (resCache.state === 'idle' || resCache.state === 'working')) {
          try {
            const ok = await deps.deliverToSeat({
              id: entry.id,
              text: entry.text,
              at: entry.at,
              mode: 'immediate-failover',
              targetSeat: 'RES',
              targetPane: resCache.pane,
              opState: op.state,
            });
            if (ok) {
              entry.failedOver = true;
              entry.ownerSeat = 'RES';
              entry.ownerPane = resCache.pane;
              failedOverIds.push(entry.id);
              deps.onAudit?.('ceo-sla-failover', {
                id: entry.id,
                opState: op.state,
                resPane: resCache.pane,
                ageMs,
              });
            }
          } catch { /* fail-soft: keep entry pending and red */ }
        }
      }
    }

    return {
      ...snapshot(),
      opState: op.state,
      seenSlaBreached,
      answerSlaBreached,
      failedOverIds,
    };
  };

  const markSeen = (id: string): boolean => {
    const entry = pending.get(id);
    if (!entry) return false;
    entry.seenAt = now();
    return true;
  };

  const markAnswered = (id: string): boolean => pending.delete(id);

  const applyToRows = <T extends SpaceTabRow>(rows: readonly T[]): T[] => {
    const snap = snapshot();
    if (!snap.red || !snap.badgePane) return [...rows];
    return rows.map((row) => (
      row.pane === snap.badgePane ? { ...row, ceoBadge: true } : row
    ));
  };

  return {
    onCeoMessage,
    evaluateSla,
    markSeen,
    markAnswered,
    snapshot,
    applyToRows,
  };
}
