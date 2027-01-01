import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62947-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('real collaboration uses distinct subscriptions and refuses without one', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-62947-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot, seed: 1, engine: 'legacy', recorder: { event() {} },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
