import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ledger-of-another-house.js';

test('a run with its own state folder cannot write to the operating checklist ledger (LEDGER-OF-ANOTHER-HOUSE)', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'another-house-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
