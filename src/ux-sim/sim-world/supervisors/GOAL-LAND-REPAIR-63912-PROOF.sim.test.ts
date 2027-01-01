import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63912-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('land repair retains broken-ledger evidence and isolates the resting prescription', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-63912-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
