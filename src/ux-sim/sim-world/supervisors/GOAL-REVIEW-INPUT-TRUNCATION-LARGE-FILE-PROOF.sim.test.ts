import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-INPUT-TRUNCATION-LARGE-FILE-PROOF.js';

for (const seed of [1, 2]) {
  test(`large review input preserves changed functions (seed ${seed})`, async () => {
    const ctx = { seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  });
}
