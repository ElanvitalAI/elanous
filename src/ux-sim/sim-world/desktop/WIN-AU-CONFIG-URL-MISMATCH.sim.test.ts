import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WIN-AU-CONFIG-URL-MISMATCH.js';

test('Windows auto-update feed check passes across three seeds', async () => {
  const [scene] = simWorldScenarios;
  expect(scene.id).toBe('WIN-AU-CONFIG-URL-MISMATCH');
  for (const seed of [1, 2, 3]) {
    const events: unknown[] = [];
    const result = await scene.run({ seed, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'accept embedded match', ok: true });
  }
});
