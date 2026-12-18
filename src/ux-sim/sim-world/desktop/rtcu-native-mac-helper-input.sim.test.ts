import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runMacHelperInputScene, simWorldScenarios, type MacInputMutation } from './rtcu-native-mac-helper-input.js';

const seeded = (start: number) => { let n = start; return () => { n += 1; return (n % 7) / 7; }; };

test('RTCU-NATIVE-MAC-HELPER-INPUT is registered in desktop and GREEN on two seeds', async () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(({ id }) => id === 'RTCU-NATIVE-MAC-HELPER-INPUT')).toBe(true);
  for (const seed of [1, 2]) {
    const events: string[] = [];
    const ctx = { seed, random: seeded(seed), recorder: { event: (name: string) => { events.push(name); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['desktop.mac-hand.input.scene', 'desktop.mac-hand.input.applied']);
  }
}, 30000);

const red: [MacInputMutation, string][] = [
  ['gate-bypass', 'gate closed: helper apply 0'],
  ['secure-unchecked', 'Secure Input refuses keys'],
  ['user-input-ignored', 'user input stops'],
];
for (const [mutation, reason] of red) {
  test(`mutation RED: ${mutation}`, async () => {
    expect(await runMacHelperInputScene(seeded(1), mutation)).toMatchObject({ ok: false, reason });
  }, 30000);
}
