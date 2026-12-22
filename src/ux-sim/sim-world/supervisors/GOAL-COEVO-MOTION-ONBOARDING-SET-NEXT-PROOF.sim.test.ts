import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-COEVO-MOTION-ONBOARDING-SET-NEXT-PROOF.js';

test('generic onboarding blocks an unreviewed customer edit before export', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'onboarding-generic-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
