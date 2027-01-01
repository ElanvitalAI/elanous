import { expect, test } from 'bun:test';
import { simWorldScenarios } from './ONE-LEFT-MENU.js';

for (const seed of [1, 2]) {
  test(`one left menu on every page (seed ${seed})`, async () => {
    const result = await simWorldScenarios[0]!.run({ seed, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  });
}
