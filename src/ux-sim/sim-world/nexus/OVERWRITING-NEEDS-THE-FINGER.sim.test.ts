import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './OVERWRITING-NEEDS-THE-FINGER.js';
import type { SimWorldScenarioContext } from '../types.js';

test("replacing or emptying a file with something in it needs the finger, adding to it does not", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'overwrites-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'OVERWRITING-NEEDS-THE-FINGER', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
