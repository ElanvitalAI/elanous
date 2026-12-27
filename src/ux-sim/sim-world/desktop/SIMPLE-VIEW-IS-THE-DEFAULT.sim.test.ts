import { expect, test } from 'bun:test';
import { simWorldScenarios } from './SIMPLE-VIEW-IS-THE-DEFAULT.js';

for (const seed of [1, 2]) {
  test(`first start is simple (seed ${seed})`, async () => {
    const result = await simWorldScenarios[0]!.run({ seed, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  });
}
