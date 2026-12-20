import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rx-sub-no-door-struct-card.js';

test('RX-SUB-NO-DOOR-STRUCT-CARD at the real sub tick and mail store', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rx-no-door-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
