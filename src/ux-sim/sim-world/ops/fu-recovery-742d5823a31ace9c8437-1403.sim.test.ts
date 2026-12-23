import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-742d5823a31ace9c8437-1403.js';

test('a second stalled hand-tab is the same cause, and a split pair folds into the older repair', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-742d5823-'));
  try {
    const ctx = { universeRoot, scenarioId: simWorldScenarios[0]!.id, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
