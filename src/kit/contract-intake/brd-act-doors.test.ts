import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/BRD-ACT-DOORS.js';

test('BRD prescription registers the requested contract before voice', async () => {
  const universeRoot = mkdtempSync(join(process.cwd(), '.brd-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000); // Two independent Bun processes load the live board and conductor.
