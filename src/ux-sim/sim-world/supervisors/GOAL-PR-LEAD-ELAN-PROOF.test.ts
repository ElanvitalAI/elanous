import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ops/pr-inventory-kpi.js';

test('RUN-DOCTOR receives the measured inventory breach and missing inventory prescriptions', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'pr-lead-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } };
    expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
