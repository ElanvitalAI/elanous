import { debug } from '../../../debug/log.js';
import type { LogRecord } from '../../../mss/logging/record.js';
import {
  emitGraphDesignEvent,
  emitGraphLoopEvent,
  emitGraphObsEvent,
  emitGraphPublishEvent,
  emitPluginBundleEvent,
  loadGraphObsCategoriesPolicy,
} from '../../../graph-runner/graph-obs-categories.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGraphObsCategoriesSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadGraphObsCategoriesPolicy();
  const captured: LogRecord[] = [];
  const off = debug.registerSink({
    name: `sim-graph-obs-s${seed}`,
    emit: (rec) => {
      if (rec.category in policy.categories) captured.push(rec);
    },
  });

  try {
    const tag = `seed-${seed}`;
    emitPluginBundleEvent('loaded', { bundle: `bundle-${tag}` }, { policy });
    emitGraphPublishEvent('validated', { bundle: `bundle-${tag}` }, { policy });
    emitGraphDesignEvent('revision-proposed', { revision: `rev-${tag}` }, { policy });
    emitGraphLoopEvent('loop-started', { trace: `trace-${tag}` }, { policy });

    const emittedPairs = captured.map((r) => `${r.category}:${r.event}`);
    const required = [
      'plugin.bundle:loaded',
      'graph.publish:validated',
      'graph.design:revision-proposed',
      'graph.loop:loop-started',
    ];
    for (const pair of required) {
      if (!emittedPairs.includes(pair)) {
        return { ok: false, reason: `missing-obs-event:${pair}`, diff: JSON.stringify(emittedPairs) };
      }
    }

    let rejectedBadEvent = false;
    try {
      emitGraphObsEvent('graph.publish', `bogus-event-${tag}`, { tag }, { policy });
    } catch {
      rejectedBadEvent = true;
    }
    if (!rejectedBadEvent) {
      return { ok: false, reason: 'undeclared-event-not-rejected', diff: JSON.stringify({ tag }) };
    }

    ctx.recorder.event('sup:graph-obs-categories', {
      seed,
      emittedCount: emittedPairs.length,
    });
    return { ok: true };
  } finally {
    off();
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-OBS-CATEGORIES',
    title: 'GRAPH-OBS-CATEGORIES: four lifecycle observation categories emit validated logs and fail closed on unknown events',
    run: runGraphObsCategoriesSim,
  },
];
