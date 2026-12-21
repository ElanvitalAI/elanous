import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-ORPHAN-HEADLESS-BROWSER-REAP-PROOF.js';

test('supervisors/GOAL-ORPHAN-HEADLESS-BROWSER-REAP-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-reap-'));
  try {
    const ctx = { universeRoot, world: 'supervisors', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
