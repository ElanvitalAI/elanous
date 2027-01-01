import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './OUTSIDE-TERMINAL-SEAL.js';
import type { SimWorldScenarioContext } from '../types.js';

test("whoever carries an outside terminal cannot read, change or repeat it, and a broken line comes back", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'outside-seal-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'OUTSIDE-TERMINAL-SEAL', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
