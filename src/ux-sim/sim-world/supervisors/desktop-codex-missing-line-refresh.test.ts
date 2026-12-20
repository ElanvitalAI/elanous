import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './desktop-codex-missing-line-refresh.js';

for (const seed of [1, 2, 3]) {
  test(`DESKTOP-CODEX-MISSING-LINE-REFRESH seed ${seed}`, async () => {
    const ctx = { seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  });
}
