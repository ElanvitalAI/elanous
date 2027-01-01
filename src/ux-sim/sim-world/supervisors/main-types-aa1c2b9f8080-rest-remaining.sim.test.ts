import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './main-types-aa1c2b9f8080-rest-remaining.js';

test('merged supervisor checks every desktop fixture context and the existing scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-types-supervisor-'));
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  try {
    const result = await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder });
    expect(result).toEqual({ ok: true });
    expect(events).toContain('fixture-readers-wired');
    expect(events).toContain('synthetic-reader-and-existing-scene');
    expect(events).toContain('main-types.typecheck');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 150_000);
