import type { CellFact, GreenFacts } from '../../../kit/grid/green-state.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const cell = (id: string, overrides: Partial<CellFact> = {}): CellFact => ({
  id, status: 'yellow', organ: 'routing', guarded: false, copied: false,
  rows: [{ id: 'C1', scene: 'fleet/example', onMain: true, prs: [], parts: [{ measured: false, proven: false, stale: false, greenWithout: false }] }],
  ...overrides,
});
export const facts = (cells: readonly CellFact[]): GreenFacts => ({ main: 'test-main', cells, unavailable: [] });
export const scenario = (id: string, run: () => void | Promise<void>): readonly SimWorldScenario[] => [{
  id, title: id, async run(ctx) {
    try { await run(); ctx.recorder.event('green-command', { id }); return { ok: true }; }
    catch (error) { return { ok: false, reason: id, diff: saw(error) }; }
  },
}];
