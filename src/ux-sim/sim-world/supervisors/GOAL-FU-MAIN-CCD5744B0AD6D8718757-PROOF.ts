import assert from 'node:assert/strict';
import { simWorldScenarios as recovery } from '../ops/fu-recovery-8ad4c08cf80b9fee9159-1249.js';
import type { SimWorldScenario } from '../types.js';

// The recovery scene is the real entry for the repaired test. It injects a fake PTY
// through ELS, the live worker reporter, census, and body captains, using this
// run's isolated universe. Its assertions also cover fresh and historical events.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-CCD5744B0AD6D8718757-PROOF',
  title: 'Historical failed hand tabs stay quiet while fresh crashes are reported',
  async run(ctx) {
    const events: Array<{ kind: string; data: unknown }> = [];
    const result = await recovery[0]!.run({ ...ctx, recorder: {
      ...ctx.recorder,
      event(kind, data) { events.push({ kind, data }); ctx.recorder.event(kind, data); },
    } });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(events.filter(e => e.kind === 'hand-tab-recovery').map(e => e.data), [
      { closed: 0, brokenState: 'failed', crashes: 1 },
    ]);
    return { ok: true };
  },
}];
