import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RUN-SCRIPT-ONE-SHOT-PROOF.js';

test('one command runs five verbs and writes five receipts; invalid input stops execution', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-script-proof-'));
  try {
    const ctx = { universeRoot, seed: 71, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
