import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './review-tick-mail-gap.js';

test('supervisors/REVIEW-TICK-MAIL-GAP-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mail-gap-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
