import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './AGENT-PATTERNS-DEBATE-AND-BOARD.js';
test('fleet/AGENT-PATTERNS-DEBATE-AND-BOARD at two seeds', async () => {
  for (const seed of [1, 7]) {
    const ctx = { world: 'fleet', scenarioId: 'AGENT-PATTERNS-DEBATE-AND-BOARD', seed, engine: 'fleet', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  }
});
