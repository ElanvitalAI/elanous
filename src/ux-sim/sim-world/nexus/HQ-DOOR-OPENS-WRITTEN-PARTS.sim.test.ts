import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './HQ-DOOR-OPENS-WRITTEN-PARTS.js';
import type { SimWorldScenarioContext } from '../types.js';

test('from outside, the owner reaches the opened parts as written in the list, and nothing beside it', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-outside-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'HQ-DOOR-OPENS-WRITTEN-PARTS', engine: 'graph', seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
