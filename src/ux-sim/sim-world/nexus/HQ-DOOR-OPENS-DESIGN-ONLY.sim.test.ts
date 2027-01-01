import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './HQ-DOOR-OPENS-DESIGN-ONLY.js';
import type { SimWorldScenarioContext } from '../types.js';

test('from outside, the owner opens Design with account and finger; every attack gets nothing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-door-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'HQ-DOOR-OPENS-DESIGN-ONLY', engine: 'graph', seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
