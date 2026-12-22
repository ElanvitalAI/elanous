import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './judge-postland-review-supply.js';

test('supervisors/JUDGE-POSTLAND-REVIEW-SUPPLY-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-postland-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
