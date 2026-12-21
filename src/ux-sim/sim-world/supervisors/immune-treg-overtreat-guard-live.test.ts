import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './immune-treg-overtreat-guard-live.js';

for (const seed of [1, 2]) test(`IMMUNE-TREG-OVERTREAT-GUARD-LIVE seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'immune-queue-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({
      universeRoot, seed, recorder: { event() {} },
    } as unknown as SimWorldScenarioContext);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
