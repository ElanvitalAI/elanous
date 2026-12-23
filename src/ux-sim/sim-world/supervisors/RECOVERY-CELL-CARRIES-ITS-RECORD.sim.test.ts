import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './RECOVERY-CELL-CARRIES-ITS-RECORD.js';

test('the cell names its record and retires only when that record closed with proof', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recovery-cell-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
