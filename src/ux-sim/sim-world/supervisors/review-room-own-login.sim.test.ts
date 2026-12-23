import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './review-room-own-login.js';

test.each(simWorldScenarios.map(s => [s.id, s] as const))('supervisors/%s', async (_, scenario) => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-review-room-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
