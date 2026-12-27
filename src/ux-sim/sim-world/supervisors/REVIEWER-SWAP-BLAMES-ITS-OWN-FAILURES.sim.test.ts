import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REVIEWER-SWAP-BLAMES-ITS-OWN-FAILURES.js';

test('review starts and running reviews in the supervisor scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-trials-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
