import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COREFIX-53267-1.js';

setDefaultTimeout(120_000);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test('legacy receipts and shipped restarts complete without another body', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['COREFIX-53267-1']);
  const scene = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-53267-'));
  dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors',
    scenarioId: scene.id,
    seed: 1,
    engine: 'graph',
    universeRoot,
    recorder: { event: () => {} },
    random: () => 0.5,
    device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  const result = await scene.run(ctx);
  expect(result).toEqual({ ok: true });
});
