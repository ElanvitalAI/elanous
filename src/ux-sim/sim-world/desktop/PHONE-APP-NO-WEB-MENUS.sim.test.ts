import { expect, test } from 'bun:test';
import { simWorldScenarios } from './PHONE-APP-NO-WEB-MENUS.js';

for (const seed of [1, 2]) {
  test(`a page inside the phone app draws no menu of the web (seed ${seed})`, async () => {
    const result = await simWorldScenarios[0]!.run({ seed, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  });
}
