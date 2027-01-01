import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PHONE-ACTIONS-ONE-LIST.js';

test.each(simWorldScenarios.flatMap((one) => [1, 2, 3].map((seed) => [one.title, seed, one] as const)))('%s (seed %i)', async (_title, seed, one) => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'phone-actions-'));
  try { expect(await one.run({ universeRoot, world: 'nexus', scenarioId: one.id, engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
