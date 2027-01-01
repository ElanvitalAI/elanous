// CAUSE-ELSEWHERE-55ADB11E79 — Five-seed hsc-pool event stays within the existing test limit.
// The scene enters through the shipped hsc-pool event scenario; only the SimKit universe boundary is synthetic.
import { simWorldFailure, type SimWorldRecorder, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as hscPoolScenarios } from '../land/hsc-pool.js';

// source: 내부 문서 `SIMKIT` §2; existing test limit: src/kit/elan-stem/pool-6.sim.test.ts:27
const EXISTING_TEST_LIMIT_MS = 120_000;
const EVENT_ID = 'ELAN-HSC-POOL-6-EVENT';
const OTHER_HSC_POOL_IDS = ['ELAN-HSC-POOL-6', 'ELAN-HSC-POOL-6-EDGE'] as const;
const EVENT_METRICS = { initial: 1, growth: 20, before_idle: 20, after_idle: 1, demand_events: 20 } as const;

type RecordedEvent = { readonly kind: string; readonly data: Readonly<Record<string, unknown>> | undefined };

function recordingRecorder(ctx: Parameters<SimWorldScenario['run']>[0], events: RecordedEvent[]): SimWorldRecorder {
  return {
    event(kind, data) {
      events.push({ kind, data });
      ctx.recorder.event(kind, data);
    },
    step: ctx.recorder.step.bind(ctx.recorder),
    seam: ctx.recorder.seam.bind(ctx.recorder),
    onNodeEntry: ctx.recorder.onNodeEntry.bind(ctx.recorder),
    onProgress: ctx.recorder.onProgress.bind(ctx.recorder),
    nodeLifecycle: ctx.recorder.nodeLifecycle.bind(ctx.recorder),
    wrapSeams: <T extends object>(seams: T) => ctx.recorder.wrapSeams(seams),
    wrapClaimStore: (store) => ctx.recorder.wrapClaimStore(store),
    finalize: (verdict) => ctx.recorder.finalize(verdict),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-55ADB11E79',
    title: 'Five-seed hsc-pool event stays within the existing test limit',
    async run(ctx) {
      const eventScenario = hscPoolScenarios.find((scenario) => scenario.id === EVENT_ID);
      if (!eventScenario) return simWorldFailure(`missing shipped scenario ${EVENT_ID}`, 'hsc-pool event entry is not registered');

      const otherIds = hscPoolScenarios
        .filter((scenario) => OTHER_HSC_POOL_IDS.includes(scenario.id as (typeof OTHER_HSC_POOL_IDS)[number]))
        .map((scenario) => scenario.id);
      // E1: the other hsc-pool users remain registered beside the event scenario.
      if (JSON.stringify(otherIds) !== JSON.stringify(OTHER_HSC_POOL_IDS)) {
        return simWorldFailure(`other hsc-pool scenarios changed: ${JSON.stringify(otherIds)}`, 'hsc-pool neighboring entries are not pinned');
      }

      const events: RecordedEvent[] = [];
      const started = performance.now();
      const outcome = await eventScenario.run({ ...ctx, recorder: recordingRecorder(ctx, events) });
      const elapsedMs = Math.round(performance.now() - started);

      // C1: the shipped five-seed entry stays below the existing 120-second test limit per seed.
      if (elapsedMs >= EXISTING_TEST_LIMIT_MS) {
        return simWorldFailure(`event scene took ${elapsedMs}ms (limit ${EXISTING_TEST_LIMIT_MS}ms)`, 'five-seed event scene exceeds the existing test limit');
      }

      const poolEvent = events.find((event) => event.kind === 'hsc-pool-6');
      const actualMetrics = (poolEvent?.data as { got?: unknown } | undefined)?.got;
      // U1: the shipped event entry reports the independent literal result for all twenty demand events and idle shrink.
      if (outcome.ok !== true || JSON.stringify(actualMetrics) !== JSON.stringify(EVENT_METRICS)) {
        return simWorldFailure(`event result ${JSON.stringify(actualMetrics)} / ${JSON.stringify(outcome)}`, 'shipped hsc-pool event did not produce the expected literal metrics');
      }

      ctx.recorder.event('cause-elsewhere-proof', {
        seed: ctx.seed,
        elapsedMs,
        eventScenario: EVENT_ID,
        otherHscPoolIds: otherIds,
        metrics: EVENT_METRICS,
      });
      return { ok: true };
    },
  },
];
