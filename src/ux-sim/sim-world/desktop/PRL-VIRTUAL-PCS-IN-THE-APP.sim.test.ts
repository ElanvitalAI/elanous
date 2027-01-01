import { expect, test } from 'bun:test';
import { simWorldScenarios } from './PRL-VIRTUAL-PCS-IN-THE-APP.js';

test('PRL-VIRTUAL-PCS-IN-THE-APP is green for seeds 1..3', async () => {
  for (const seed of [1, 2, 3]) {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: simWorldScenarios[0]!.id, engine: 'legacy', seed, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  }
});
