// Pin the real J7 entry point changed by 428e335b55: its synthetic overloads must reach Grok or waiver, not AGY.
import { simWorldScenarios as judging } from '../judging/scenarios.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FC912EF97DD4891AAA85-PROOF',
  title: 'Overloaded review routes fall back to Grok or wait with one waiver',
  async run(ctx) {
    const j7 = judging.find(scene => scene.id === 'J7');
    if (!j7) return { ok: false, reason: 'J7 missing', diff: 'judging entry point J7 was not registered' };
    let observed: Record<string, unknown> | undefined;
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        ctx.recorder.event(kind, data);
        if (kind === 'judging:provider-fallback') observed = data?.actual as Record<string, unknown> | undefined;
      },
    };
    const outcome = await j7.run({ ...ctx, recorder });
    const actual = observed && {
      distinctRetries: typeof observed.first === 'string' && typeof observed.second === 'string' && observed.first !== observed.second,
      fallback: observed.fallback, fallbackEngine: observed.fallbackEngine,
      hot: observed.hot, hotVia: observed.hotVia, glmUsed: observed.glmUsed,
      alarms: observed.alarms, end: observed.end,
    };
    const expected = { distinctRetries: true, fallback: 'grok', fallbackEngine: 'grok', hot: null, hotVia: 'wait', glmUsed: false, alarms: 1, end: 'retry-other-route' };
    const ok = outcome.ok && JSON.stringify(actual) === JSON.stringify(expected);
    ctx.recorder.event('fu-main-fallback-proof', { actual: actual ?? null, expected, outcome, ok });
    return ok ? { ok: true } : { ok: false, reason: 'J7 fallback proof mismatch', diff: JSON.stringify({ actual: actual ?? null, expected, outcome }) };
  },
}];
