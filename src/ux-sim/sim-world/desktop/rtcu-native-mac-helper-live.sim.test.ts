import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-native-mac-helper-live.js';

test('installed-helper roundtrip is registered and passes two synthetic seeds', async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(
    ({ id }) => id === 'RTCU-NATIVE-MAC-HELPER-LIVE')).toBe(true);
  for (const seed of [1, 2]) {
    let n = seed;
    const events: { name: string; data: unknown }[] = [];
    const ctx = { seed, random: () => (++n % 7) / 7,
      recorder: { event(name: string, data: unknown) { events.push({ name, data }); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter(row => row.name === 'desktop.mac-helper.signature')).toHaveLength(5);
    expect(events.at(-1)).toEqual({ name: 'desktop.mac-helper.roundtrip',
      data: { universe: 'test', hardwareReceipt: false } });
  }
}, 30000);
