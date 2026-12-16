import { expect, test } from 'bun:test';
import { simWorldScenarios } from './class-code-local-cleanup.js';

for (const seed of [1, 2, 3]) {
  test(`class code local cleanup · seed ${seed}`, async () => {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({
      seed, recorder: { event: (_name: string, data: unknown) => events.push(data) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  });
}
