import assert from 'node:assert/strict';
import { simWorldScenarios as proof } from './goal-main-types-aa913cb9c166-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-AA913CB9C166-REST-REMAINING',
  title: 'Desktop fixture type repairs remain valid',
  async run(ctx) {
    const events: Array<{ kind: string; data: unknown }> = [];
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        events.push({ kind, data });
        ctx.recorder.event(kind, data);
      },
      step(node: string, round?: number | null) { ctx.recorder.step(node, round); },
    };
    const result = await proof[0]!.run({ ...ctx, recorder });
    assert.deepEqual(result, { ok: true }, 'existing fixture diagnostics and mutation checks pass');
    assert.deepEqual(events.filter((event) => event.kind === 'main-types.aa913cb9c166'), [
      { kind: 'main-types.aa913cb9c166', data: { fixtures: 5, removed: 5 } },
    ], 'all five fixtures and synthetic removals were checked');
    assert.deepEqual(events.filter((event) => event.kind === 'main-types.proof'), [
      { kind: 'main-types.proof', data: { scenarios: 10, productRead: true } },
    ], 'previous desktop paths still run');
    return { ok: true };
  },
}];
