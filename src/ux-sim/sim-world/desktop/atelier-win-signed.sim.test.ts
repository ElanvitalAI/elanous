import { expect, test } from 'bun:test';
import { simWorldScenarios } from './atelier-win-signed.js';

test('signed Windows scene checks packaging, refusals and evidence across three seeds', async () => {
  const [scene] = simWorldScenarios;
  expect(scene.id).toBe('ATELIER-WIN-SIGNED');
  for (const seed of [1, 2, 3]) {
    const events: unknown[] = [];
    const result = await scene.run({ seed, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'verified installer and publisher', ok: true });
  }
});
