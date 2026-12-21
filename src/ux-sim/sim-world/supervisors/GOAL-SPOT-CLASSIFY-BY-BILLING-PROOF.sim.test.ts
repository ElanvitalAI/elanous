import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-CLASSIFY-BY-BILLING-PROOF.js';

test(simWorldScenarios[0]!.id, async () => {
  const universeRoot = mkdtempSync('/tmp/spot-billing-');
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
