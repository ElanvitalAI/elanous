import { debugLog } from './debug';
import { applyHudSegmentEnvelope, type HudSegmentPayload } from './feedback-block-accumulator';
import type { FeedbackEnvelopeWire } from './feedback-envelope';

// PLAN-chat-hud-multi-surface-port-2026-05-13 §4 M1 — process-wide HUD
// state lives OUTSIDE the per-turn `ChatBlock[]` because HUD is shared
// across every chat session/tab in the PWA (multi-tab observers all see
// the same `↯ variant · ctx 87% · ● 2 agents` strip). Subscribers are
// fanned out per applied envelope; renderer (M4 `<ChatHud>`) snapshots
// inside its callback. Keep the store keyed by segment `key` so a flood
// of updates on one segment doesn't bloat memory.
const hudSegments: Map<string, HudSegmentPayload> = new Map();
const hudSubscribers: Set<() => void> = new Set();

// useSyncExternalStore requires getSnapshot to be referentially stable
// across calls when the underlying store hasn't changed — otherwise
// React detects "store changed" on every render and re-enters, hitting
// React error #185 (Maximum update depth) which the error boundary
// surfaces as #418 (hydration mismatch). Cache the sorted array and
// invalidate inside the mutation path (notifyHudSubscribers).
let hudSnapshotCache: HudSegmentPayload[] = [];
let hudSnapshotDirty = false;

/** Snapshot priority-sorted HUD segments. Callers MUST treat the array
 *  as immutable; identity is stable until the next mutation. */
export function getHudSegmentsSnapshot(): HudSegmentPayload[] {
  if (hudSnapshotDirty) {
    hudSnapshotCache = Array.from(hudSegments.values()).sort(
      (a, b) => (a.priority ?? 50) - (b.priority ?? 50),
    );
    hudSnapshotDirty = false;
  }
  return hudSnapshotCache;
}

/** Subscribe to HUD-state changes. Returns unsubscribe. Callback fires
 *  once per applied envelope — duplicates / malformed envelopes silent. */
export function subscribeHudSegments(callback: () => void): () => void {
  hudSubscribers.add(callback);
  return () => {
    hudSubscribers.delete(callback);
  };
}

/** Test-only — reset HUD state + subscribers between cases. Not exported
 *  via the index barrel; importing modules grab it directly when needed. */
export function __resetHudStateForTest(): void {
  hudSegments.clear();
  hudSubscribers.clear();
  hudSnapshotCache = [];
  hudSnapshotDirty = false;
}

function notifyHudSubscribers(): void {
  hudSnapshotDirty = true;
  for (const cb of hudSubscribers) {
    try {
      cb();
    } catch (err) {
      // A buggy subscriber must not poison the wire path. Surface to
      // debug log; subscriber's own error handler should catch.
      debugLog('chat-runtime.hud.subscriber-error', err);
    }
  }
}

/** Returns true if the envelope was a HUD segment (and was consumed —
 *  caller must NOT then also pass it through applyFeedbackEnvelope).
 *  Process-wide: NOT gated by turn lifecycle (multi-tab observer that
 *  has `dropCurrentTurn=true` should still receive HUD updates). */
export function maybeDispatchHudEnvelope(env: FeedbackEnvelopeWire): boolean {
  if (env.kind !== 'hud.segment') return false;
  const result = applyHudSegmentEnvelope(hudSegments, env);
  if (result === 'applied') notifyHudSubscribers();
  return true;
}

/** Public dispatcher for HUD envelopes arriving OUTSIDE the chat-runtime
 *  onFeedback path — e.g. ChatLayout's long-lived `/v1/events?topics=
 *  hud.segment` SSE subscriber synthesizes envelopes via
 *  `consumeHudSegmentSse` (daemon-client.ts M4) and hands them off
 *  here. Internally identical to the onFeedback short-circuit so a
 *  single store + subscriber set serve both paths. */
export function dispatchHudSegmentEnvelope(env: FeedbackEnvelopeWire): void {
  maybeDispatchHudEnvelope(env);
}
