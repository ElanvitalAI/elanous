import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './HANGUL-TYPED-IN-THE-TERMINAL-ARRIVES-WHOLE.js';

for (const seed of [1, 42]) test(`desktop/HANGUL-TYPED-IN-THE-TERMINAL-ARRIVES-WHOLE seed ${seed}`, async () => {
  const checks: unknown[] = [];
  const recorder = { event(_name: string, data: unknown) { checks.push(data); } } as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(entry => entry.id === scenario.id)).toBe(true);
  expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot: '', random: () => seed / 100, device: () => { throw new Error('unexpected device'); }, readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()), recorder })).toEqual({ ok: true });
  expect(checks.length).toBeGreaterThan(15);
}, 30000);
