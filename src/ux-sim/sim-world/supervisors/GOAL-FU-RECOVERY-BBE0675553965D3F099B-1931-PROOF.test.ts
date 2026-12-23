import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-BBE0675553965D3F099B-1931-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-BBE0675553965D3F099B-1931-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-51129-1-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
