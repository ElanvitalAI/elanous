// CANVAS-RUN-OVERLAY feed (PWA side) — the daemon's run ledger projection (GET /v1/graphs/<id>/run-feed/<runId>) ⊕ each
// organ node's organ-event@1 lines → the run overlay's ledger. Pure (no DOM, no fetch).
//
// The organ box badge is the stage the same reducer (`foldStage`) folds for the Elan stage — here, only the lines of the
// generation the run called (organ ref `gen`). Replay folds the lines up to the cut's time (`organAt`), so a past cut never
// shows the organ's end state. Nothing is recomputed from the badge side.
import type { GraphRunFeedLedgerWire } from '../../nexus/client';
import { foldStage, type StageLine, type StagePolicy, type StageState } from '../../../../../src/work-canvas/elan-stage';
import type { RunOverlayLedger } from './run-overlay';

/** Distinguish an absent event record from one that could not be read. */
export function runRecordNotice(feed: Pick<GraphRunFeedLedgerWire, 'eventsMissing' | 'eventsUnreadable'>): string | null {
  if (feed.eventsUnreadable) return 'Could not read the event record for this run.';
  if (feed.eventsMissing) return 'No event record is available for this run.';
  return null;
}

/** Pure: the organ lines of one generation, in their own order. */
export function organGenLines(lines: readonly Record<string, unknown>[], gen: number): StageLine[] {
  return (lines as StageLine[]).filter((l) => l.gen === gen).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

/** Pure: feed ledger ⊕ organ lines (node → that organ's events) → the overlay ledger. A node whose lines are missing or
 *  whose policy is unknown gets no organ badge (never zeros). */
export function overlayLedgerFromFeed(
  feed: GraphRunFeedLedgerWire,
  organLines: Readonly<Record<string, readonly Record<string, unknown>[]>>,
  policy: StagePolicy | null,
): RunOverlayLedger {
  const organs: Record<string, StageState> = {};
  const genLines: Record<string, StageLine[]> = {};
  if (policy) {
    for (const [node, lines] of Object.entries(feed.stageLines ?? {})) {
      if (!lines.length) continue;
      genLines[node] = lines as StageLine[];
      organs[node] = foldStage(genLines[node], policy);
    }
    for (const [node, ref] of Object.entries(feed.organRefs)) {
      const lines = organLines[node];
      if (!lines) continue;
      const mine = organGenLines(lines, ref.gen);
      if (!mine.length) continue;
      genLines[node] = mine;
      organs[node] = foldStage(mine, policy);
    }
  }
  const tsAt = (seq: number): string | null => {
    let ts: string | null = null;
    for (const s of feed.steps) { if (s.seq <= seq) ts = s.ts; else break; }
    return ts;
  };
  return {
    runId: feed.runId, graphId: feed.graphId, graphVersion: feed.graphVersion, status: feed.status, startedAt: feed.startedAt,
    steps: feed.steps, maps: feed.maps, roads: feed.roads, organs, eventsUnreadable: feed.eventsUnreadable,
    ...(feed.graphWarnings?.length ? { graphWarnings: feed.graphWarnings } : {}),
    organAt: (node, upto) => {
      const lines = genLines[node];
      const ts = tsAt(upto);
      if (!lines || !policy || ts === null) return null;
      const before = lines.filter((l) => typeof l.at === 'string' && l.at <= ts);
      return before.length ? foldStage(before, policy) : null;
    },
  };
}
