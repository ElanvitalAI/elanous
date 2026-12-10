import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './stale-topblocker-ready-count.js';
import type { SimWorldScenarioContext } from '../types.js';

test('land readiness and order basis exclude binding preflight refusals', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gate-readiness-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
