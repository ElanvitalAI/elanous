// SIM-WORLD supervisors · SIM-TIMELINE-VIEW (0.4.9 P1):
// Verifies side-by-side engine/seed diffing, responsive ELS timeline widget rendering,
// PWA timeline view HTML generation, and 5-surface viewport captures across seeds 1-5.
import {
  captureTimelineFiveSurfaceMatrix,
  compareSimTimelines,
  laneFromWatchEvents,
} from '../timeline-view.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSimTimelineView(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const mk = (seq: number, event: string, verdict: string) => ({
    id: `00000000-0000-4000-8000-${String(ctx.seed * 100 + seq).padStart(12, '0')}`,
    runId: `run-${ctx.engine}-${ctx.seed}`,
    sequence: seq,
    at: '2026-12-01T10:00:00.000Z',
    event,
    verdict,
  });

  const left = laneFromWatchEvents(`legacy#${ctx.seed}`, 'legacy', ctx.seed, [
    mk(1, 'observe', 'pass'),
    mk(2, 'act', 'pass'),
  ]);
  const right = laneFromWatchEvents(`graph#${ctx.seed}`, 'graph', ctx.seed, [
    mk(1, 'observe', 'pass'),
    mk(2, 'act', 'fail'),
  ]);

  const cmp = compareSimTimelines(left, right);
  if (cmp.identical || cmp.matchedCount !== 1 || cmp.divergedCount !== 1) {
    return fail('diff-classification-wrong', cmp);
  }

  const matrix = captureTimelineFiveSurfaceMatrix(cmp);
  if (matrix.length !== 5) return fail('five-surface-matrix-incomplete', matrix.length);

  for (const item of matrix) {
    if (item.maxObservedLineWidth > item.surface.widthCols) {
      return fail('widget-width-overflow', { surface: item.surface.id, width: item.maxObservedLineWidth, cap: item.surface.widthCols });
    }
    if (!item.pwaView.html.includes(`data-surface="${item.surface.id}"`)) {
      return fail('pwa-surface-missing', item.surface.id);
    }
  }

  ctx.recorder.event('sim:timeline-view', {
    seed: ctx.seed,
    engine: ctx.engine,
    surfaces: matrix.map((m) => m.surface.id),
    divergedCount: cmp.divergedCount,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIM-TIMELINE-VIEW-5SURFACE',
    title: 'SIM-TIMELINE-VIEW compares engine/seed timelines side-by-side across PWA, Fold, and ELS 5-surface profiles',
    run: runSimTimelineView,
  },
];
