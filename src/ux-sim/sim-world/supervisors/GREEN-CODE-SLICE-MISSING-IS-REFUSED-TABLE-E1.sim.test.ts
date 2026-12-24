import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GREEN-CODE-SLICE-MISSING-IS-REFUSED-TABLE-E1.js';
import type { SimWorldScenarioContext } from '../types.js';

test('E1 nonempty table reads members as written', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-table-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
