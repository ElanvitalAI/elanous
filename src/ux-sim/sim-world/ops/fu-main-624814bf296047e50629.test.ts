import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fu-main-624814bf296047e50629.js';
import type { SimWorldScenarioContext } from '../types.js';

test('missing original failure record cannot become a green recovery claim', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-evidence-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toContain('unresolved');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
