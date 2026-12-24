import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REPAIR-ASK-WAITS-FOR-THE-LEDGER.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisors/REPAIR-ASK-WAITS-FOR-THE-LEDGER', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-ask-waits-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
