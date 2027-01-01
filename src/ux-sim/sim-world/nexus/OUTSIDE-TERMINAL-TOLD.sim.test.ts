import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './OUTSIDE-TERMINAL-TOLD.js';
import type { SimWorldScenarioContext } from '../types.js';

test("a terminal opened from outside is told on the phone of its owner", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'outside-told-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'OUTSIDE-TERMINAL-TOLD', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
