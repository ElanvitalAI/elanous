import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './DOOR-NEEDS-MY-FINGER.js';
import type { SimWorldScenarioContext } from '../types.js';

test('seven attempts on one door accept only a fresh owner proof once', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'finger-door-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'DOOR-NEEDS-MY-FINGER', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
