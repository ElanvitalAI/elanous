import { expect, test } from 'bun:test';
import { simWorldScenarios } from './review-fail-auto-classify.js';

test('REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE scene is green', async () => {
  const r = await simWorldScenarios[0]!.run({} as never);
  expect(r, JSON.stringify(r)).toEqual({ ok: true });
}, 120000);
