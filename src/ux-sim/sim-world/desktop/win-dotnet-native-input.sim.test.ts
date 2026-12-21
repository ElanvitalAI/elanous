import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-dotnet-native-input.js';

test('WIN-DOTNET-NATIVE-INPUT runs through the Windows hand door', async () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(row => row.id === 'WIN-DOTNET-NATIVE-INPUT')).toBe(true);
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 15000);
