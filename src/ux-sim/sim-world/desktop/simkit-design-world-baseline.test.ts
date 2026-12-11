import { resolve } from 'node:path';
import { desktopDesignScenes } from './simkit-design-ab.js';
import { judgeSimWorldScenario, resolveSimWorldExpectation, SIM_WORLD_RED_VERDICTS } from '../expect.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const entry = 'design/DESIGN-PICK-TO-LAYER';
const expectFile = resolve(import.meta.dir, '../../worlds/sim-world-expect.json');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMKIT-DESIGN-WORLD-BASELINE',
  title: 'Missing design entry is visible as a failure',
  async run(ctx) {
    const table = readSimWorldExpectTable(expectFile);
    const tableWithoutEntry = {
      ...table,
      entries: Object.fromEntries(Object.entries(table.entries).filter(([key]) => key !== entry)),
    };
    const expectation = resolveSimWorldExpectation(tableWithoutEntry, null, 'design', 'DESIGN-PICK-TO-LAYER', ctx.engine);
    const verdict = judgeSimWorldScenario({ ...expectation, actual: 'pass', observedReason: null });
    ctx.recorder.step('design-entry-expectation');
    ctx.recorder.event('design.entry-verdict', { entry, expected: expectation.expected, verdict });
    if (expectation.expected !== null || verdict !== 'unlisted' || !SIM_WORLD_RED_VERDICTS.includes(verdict))
      return { ok: false, diff: `${entry}: missing entry returned ${verdict}, expected unlisted failure`, reason: 'missing design entry passed' };
    return { ok: true };
  },
}];

if (process.env.NODE_ENV === 'test' && process.argv[1]?.endsWith('simkit-design-world-baseline.test.ts')) {
  const { expect, test } = await import('bun:test');
  test('desktop design coverage identifies absent registrations', () => {
    expect(desktopDesignScenes(['design/DESIGN-PICK-TO-LAYER', 'desktop/DESKTOP-FIRST-SCREEN'], ['design/DESIGN-PICK-TO-LAYER'])).toEqual({
      status: 'missing', missing: ['desktop/DESKTOP-FIRST-SCREEN'],
      reason: 'desktop design scenes are not registered', nextAction: 'register the missing scenes',
    });
    expect(desktopDesignScenes(['design/DESIGN-PICK-TO-LAYER'], ['design/DESIGN-PICK-TO-LAYER']).status).toBe('covered');
  });
  for (const engine of ['legacy', 'graph'] as const) {
    test(`desktop reports missing design world entry as failure on ${engine}`, async () => {
      const events: { name: string; payload: unknown }[] = [];
      const ctx = { engine, recorder: {
        step() {},
        event(name: string, payload: unknown) { events.push({ name, payload }); },
      } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events).toEqual([{ name: 'design.entry-verdict', payload: {
        entry: 'design/DESIGN-PICK-TO-LAYER', expected: null, verdict: 'unlisted',
      } }]);
    });
  }
}
