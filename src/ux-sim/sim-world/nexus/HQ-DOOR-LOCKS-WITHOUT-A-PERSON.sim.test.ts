import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './HQ-DOOR-LOCKS-WITHOUT-A-PERSON.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a page left open outside locks without a person, and only the finger opens it again', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-locks-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'HQ-DOOR-LOCKS-WITHOUT-A-PERSON', engine: 'graph', seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
