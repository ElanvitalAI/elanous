import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-11-PROOF.js';

for (const engine of ['legacy', 'graph'] as const) test(`recovery retry and open PR harvest: ${engine}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-proof-'));
  try {
    const ctx = { universeRoot, engine, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
