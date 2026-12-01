// SIM-TIMELINE-VIEW (0.4.9 P1): unit tests for side-by-side engine/seed diffing,
// ELS widget rendering, PWA view model/HTML escaping, and 5-surface capture matrix.
import { describe, expect, test } from 'bun:test';
import type { SimWorldWatchEvent } from '../world-watch.js';
import {
  buildPwaTimelineView,
  captureTimelineFiveSurfaceMatrix,
  compareSimTimelines,
  laneFromWatchEvents,
  renderElsTimelineWidget,
  TIMELINE_FIVE_SURFACES,
} from './timeline-view.js';

function watchRow(seq: number, event: string, verdict: string, runId = 'run-1'): SimWorldWatchEvent {
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    runId,
    sequence: seq,
    at: '2026-12-01T10:00:00.000Z',
    event,
    verdict,
  };
}

describe('SIM-TIMELINE-VIEW (PWA + ELS side-by-side engine/seed timeline)', () => {
  test('aligns legacy vs graph watch events, detects parity and divergence, and escapes HTML', () => {
    const legacy = laneFromWatchEvents('legacy#1', 'legacy', 1, [
      watchRow(1, 'intake', 'pass'),
      watchRow(2, 'verify', 'pass'),
    ]);
    const graphSame = laneFromWatchEvents('graph#1', 'graph', 1, [
      watchRow(1, 'intake', 'pass'),
      watchRow(2, 'verify', 'pass'),
    ]);
    const parity = compareSimTimelines(legacy, graphSame);
    expect(parity.identical).toBe(true);
    expect(parity.matchedCount).toBe(2);
    expect(parity.divergedCount).toBe(0);

    const graphDiff = laneFromWatchEvents('graph#2', 'graph', 2, [
      watchRow(1, 'intake', 'pass'),
      watchRow(2, 'verify<script>', 'fail'),
      watchRow(3, 'rollback', 'pass'),
    ]);
    const diff = compareSimTimelines(legacy, graphDiff);
    expect(diff.identical).toBe(false);
    expect(diff.matchedCount).toBe(1);
    expect(diff.divergedCount).toBe(2);
    expect(diff.rows[1]!.diff).toBe('diverged');
    expect(diff.rows[2]!.diff).toBe('right-only');

    const pwa = buildPwaTimelineView(diff, TIMELINE_FIVE_SURFACES[0]!);
    expect(pwa.html).toContain('data-screen="sim-timeline"');
    expect(pwa.html).toContain('data-diff="diverged"');
    expect(pwa.html).not.toContain('<script>');
    expect(pwa.html).toContain('&lt;script&gt;');
  });

  test('renders responsive ELS widget within viewport width and captures all 5 surface profiles', () => {
    const left = laneFromWatchEvents('legacy#1', 'legacy', 1, [
      watchRow(1, 'step.start', 'pass'),
      watchRow(2, 'step.check', 'pass'),
    ]);
    const right = laneFromWatchEvents('graph#1', 'graph', 1, [
      watchRow(1, 'step.start', 'pass'),
      watchRow(2, 'step.check', 'fail'),
    ]);
    const comparison = compareSimTimelines(left, right);

    const matrix = captureTimelineFiveSurfaceMatrix(comparison);
    expect(matrix).toHaveLength(5);
    for (const item of matrix) {
      const cap = item.surface.widthCols;
      expect(item.maxObservedLineWidth <= cap).toBe(true);
      expect(item.pwaView.html).toContain(`data-surface="${item.surface.id}"`);
    }

    const narrow = renderElsTimelineWidget(comparison, { cols: 40 });
    expect(narrow.some((l) => l.includes('L:step.check'))).toBe(true);
    expect(narrow.some((l) => l.includes('R:step.check'))).toBe(true);
  });
});
