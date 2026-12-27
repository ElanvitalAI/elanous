import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TERMINAL-KEEPS-5000-LINES.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('desktop/TERMINAL-KEEPS-5000-LINES', async () => {
  const checks: unknown[] = [];
  const recorder = { event(_name: string, data: unknown) { checks.push(data); } } as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some((entry) => entry.id === scenario.id)).toBe(true);
  expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0, device: () => { throw new Error('unexpected device'); }, readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()), recorder })).toEqual({ ok: true });
  expect(checks).toHaveLength(3);
  console.log('scrollback observations:', JSON.stringify(checks));
}, 30000);
