// SIM-TIMELINE-VIEW (0.4.9 P1):
// Turns `sim world watch` event streams and recorder walks into a unified side-by-side
// engine/seed comparison timeline for both PWA and `els` widgets across 5 viewport profiles.
import type { SimWorldWatchEvent } from '../world-watch.js';
import type { SimWorldEngine } from './types.js';

export type TimelineSurfaceId =
  | 'pwa-desktop'
  | 'pwa-mobile'
  | 'fold-open'
  | 'fold-cover'
  | 'els-widget';

export interface TimelineSurfaceProfile {
  readonly id: TimelineSurfaceId;
  readonly label: string;
  readonly layout: 'side-by-side' | 'stacked';
  readonly widthCols: number;
}

export const TIMELINE_FIVE_SURFACES: readonly TimelineSurfaceProfile[] = [
  { id: 'pwa-desktop', label: 'PWA Desktop', layout: 'side-by-side', widthCols: 120 },
  { id: 'pwa-mobile', label: 'PWA Mobile', layout: 'stacked', widthCols: 44 },
  { id: 'fold-open', label: 'Fold Unfolded', layout: 'side-by-side', widthCols: 96 },
  { id: 'fold-cover', label: 'Fold Cover', layout: 'stacked', widthCols: 40 },
  { id: 'els-widget', label: 'ELS Widget', layout: 'side-by-side', widthCols: 80 },
];

export interface TimelineRunLane {
  readonly label: string;
  readonly engine: SimWorldEngine;
  readonly seed: number;
  readonly events: readonly {
    readonly seq: number;
    readonly kind: string;
    readonly verdict: string;
    readonly detail?: string;
  }[];
}

export type TimelineDiffKind = 'match' | 'diverged' | 'left-only' | 'right-only';

export interface TimelineAlignedRow {
  readonly index: number;
  readonly left: TimelineRunLane['events'][number] | null;
  readonly right: TimelineRunLane['events'][number] | null;
  readonly diff: TimelineDiffKind;
}

export interface SimTimelineComparison {
  readonly leftLabel: string;
  readonly rightLabel: string;
  readonly leftEngine: SimWorldEngine;
  readonly rightEngine: SimWorldEngine;
  readonly leftSeed: number;
  readonly rightSeed: number;
  readonly identical: boolean;
  readonly matchedCount: number;
  readonly divergedCount: number;
  readonly rows: readonly TimelineAlignedRow[];
}

export interface PwaTimelineViewModel {
  readonly screenId: 'sim-timeline';
  readonly surface: TimelineSurfaceProfile;
  readonly comparison: SimTimelineComparison;
  readonly headline: string;
  readonly html: string;
}

/** Convert `sim world watch` events into a normalized `TimelineRunLane`. */
export function laneFromWatchEvents(
  label: string,
  engine: SimWorldEngine,
  seed: number,
  watchEvents: readonly SimWorldWatchEvent[],
): TimelineRunLane {
  return {
    label,
    engine,
    seed,
    events: watchEvents.map((ev, idx) => ({
      seq: ev.sequence ?? idx + 1,
      kind: ev.event,
      verdict: ev.verdict,
      detail: ev.runId,
    })),
  };
}

/** Align two simulation run lanes side-by-side (engine vs engine or seed vs seed) and classify diffs. */
export function compareSimTimelines(left: TimelineRunLane, right: TimelineRunLane): SimTimelineComparison {
  const total = Math.max(left.events.length, right.events.length);
  const rows: TimelineAlignedRow[] = [];
  let matchedCount = 0;
  let divergedCount = 0;

  for (let i = 0; i < total; i++) {
    const l = left.events[i] ?? null;
    const r = right.events[i] ?? null;
    let diff: TimelineDiffKind;
    if (l && r) {
      if (l.kind === r.kind && l.verdict === r.verdict) {
        diff = 'match';
        matchedCount += 1;
      } else {
        diff = 'diverged';
        divergedCount += 1;
      }
    } else if (l) {
      diff = 'left-only';
      divergedCount += 1;
    } else {
      diff = 'right-only';
      divergedCount += 1;
    }
    rows.push({ index: i, left: l, right: r, diff });
  }

  return {
    leftLabel: left.label,
    rightLabel: right.label,
    leftEngine: left.engine,
    rightEngine: right.engine,
    leftSeed: left.seed,
    rightSeed: right.seed,
    identical: divergedCount === 0,
    matchedCount,
    divergedCount,
    rows,
  };
}

function fitText(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text.padEnd(maxLen);
  if (maxLen === 1) return text.slice(0, 1);
  return `${text.slice(0, maxLen - 1)}…`;
}

/** Render an `els` declarative timeline widget respecting the viewport column width (side-by-side or stacked). */
export function renderElsTimelineWidget(
  comparison: SimTimelineComparison,
  viewport: { readonly cols: number },
): readonly string[] {
  const cols = Math.max(24, viewport.cols); // 출처: minimum readable terminal widget width
  const sideBySideThreshold = 68; // 출처: minimum column width for 2-column engine/seed diff table
  const statusTag = comparison.identical ? 'PARITY' : `DIFF(${comparison.divergedCount})`;
  const header = fitText(`SIM TIMELINE · ${comparison.leftLabel} vs ${comparison.rightLabel} · ${statusTag}`, cols);
  const lines: string[] = [header, '-'.repeat(cols)];

  if (cols >= sideBySideThreshold) {
    const half = Math.floor((cols - 5) / 2);
    lines.push(`${fitText(comparison.leftLabel, half)} | ${fitText(comparison.rightLabel, half)} | !`);
    for (const row of comparison.rows) {
      const lText = row.left ? `#${row.left.seq} ${row.left.kind} [${row.left.verdict}]` : '(none)';
      const rText = row.right ? `#${row.right.seq} ${row.right.kind} [${row.right.verdict}]` : '(none)';
      const marker = row.diff === 'match' ? '=' : '!';
      lines.push(`${fitText(lText, half)} | ${fitText(rText, half)} | ${marker}`);
    }
  } else {
    for (const row of comparison.rows) {
      const marker = row.diff === 'match' ? '=' : '!';
      const lText = row.left ? `${row.left.kind}[${row.left.verdict}]` : '(none)';
      const rText = row.right ? `${row.right.kind}[${row.right.verdict}]` : '(none)';
      lines.push(fitText(`${marker} #${row.index + 1} L:${lText}`, cols));
      lines.push(fitText(`    R:${rText}`, cols));
    }
  }

  return lines.map((line) => line.slice(0, cols));
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Build the PWA timeline screen view model and HTML fragment for a given viewport surface profile. */
export function buildPwaTimelineView(
  comparison: SimTimelineComparison,
  surface: TimelineSurfaceProfile,
): PwaTimelineViewModel {
  const headline = `${comparison.leftLabel} vs ${comparison.rightLabel} — ${comparison.identical ? 'Parity' : `${comparison.divergedCount} divergence(s)`}`;
  const rowsHtml = comparison.rows.map((row) => {
    const leftCell = row.left ? `#${row.left.seq} ${escapeHtml(row.left.kind)} (${escapeHtml(row.left.verdict)})` : '—';
    const rightCell = row.right ? `#${row.right.seq} ${escapeHtml(row.right.kind)} (${escapeHtml(row.right.verdict)})` : '—';
    return `<div class="sim-row sim-diff-${row.diff}" data-diff="${row.diff}"><span class="sim-left">${leftCell}</span><span class="sim-right">${rightCell}</span></div>`;
  }).join('');

  const html = `<section data-screen="sim-timeline" data-surface="${surface.id}" data-layout="${surface.layout}"><h2>${escapeHtml(headline)}</h2><div class="sim-lanes">${rowsHtml}</div></section>`;
  return {
    screenId: 'sim-timeline',
    surface,
    comparison,
    headline,
    html,
  };
}

/** Capture deterministic 5-surface verification outputs (PWA desktop/mobile, Fold open/cover, ELS widget). */
export function captureTimelineFiveSurfaceMatrix(comparison: SimTimelineComparison): readonly {
  readonly surface: TimelineSurfaceProfile;
  readonly widgetLines: readonly string[];
  readonly pwaView: PwaTimelineViewModel;
  readonly maxObservedLineWidth: number;
}[] {
  return TIMELINE_FIVE_SURFACES.map((surface) => {
    const widgetLines = renderElsTimelineWidget(comparison, { cols: surface.widthCols });
    const pwaView = buildPwaTimelineView(comparison, surface);
    const maxObservedLineWidth = widgetLines.reduce((acc, line) => Math.max(acc, line.length), 0);
    return { surface, widgetLines, pwaView, maxObservedLineWidth };
  });
}
