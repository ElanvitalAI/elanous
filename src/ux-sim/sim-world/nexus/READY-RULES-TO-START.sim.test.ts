import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './READY-RULES-TO-START.js';
import type { SimWorldScenarioContext } from '../types.js';

test('ready rules take one blank, stay off until tried and enabled, and hide mail', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ready-rules-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'READY-RULES-TO-START', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
