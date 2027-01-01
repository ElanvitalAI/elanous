import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './EVENT-RULE-RESULT-SHOWN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('after the yes the work is done, its record says how it stands, and its notice leads to the result', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'event-rule-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'EVENT-RULE-RESULT-SHOWN', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
