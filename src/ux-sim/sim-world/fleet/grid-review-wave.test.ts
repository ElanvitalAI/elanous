import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReviewSessions, simWorldScenarios } from './grid-review-wave.js';

test('the scene check rejects the author conversation and accepts a new one', () => {
  const pr = { pr: 1, authorSessionId: 'author' };
  expect(checkReviewSessions(pr, ['author']).ok).toBe(false);
  expect(checkReviewSessions(pr, ['reader']).ok).toBe(true);
  expect(checkReviewSessions(pr, ['reader', 'author']).ok).toBe(false);
  expect(checkReviewSessions(pr, []).ok).toBe(false);
  expect(checkReviewSessions(pr, [undefined]).ok).toBe(false);
});

test('the review wave scene passes with separate conversations', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-wave-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
