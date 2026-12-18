import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runMacHelperScreenScene, simWorldScenarios, type MacScreenMutation } from './rtcu-native-mac-helper-screen.js';

const seeded = (start: number) => { let n = start; return () => { n += 1; return (n % 7) / 7; }; };

test('RTCU-NATIVE-MAC-HELPER-SCREEN is registered in desktop and GREEN on two seeds', async () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(({ id }) => id === 'RTCU-NATIVE-MAC-HELPER-SCREEN')).toBe(true);
  for (const seed of [1, 2]) {
    const events: string[] = [];
    const ctx = { seed, random: seeded(seed), recorder: { event: (name: string) => { events.push(name); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['desktop.mac-hand.screen.scene']);
  }
}, 30000);

const red: [MacScreenMutation, string][] = [
  ['held-leaks', 'unjudged focus holds the frame'],
  ['unmasked', 'password field masked'],
  ['stale-hidden', 'stale grant → staleGrant ⊕ permission error'],
  ['pixels-stdout', 'password field masked'],
];
for (const [mutation, reason] of red) {
  test(`mutation RED: ${mutation}`, async () => {
    expect(await runMacHelperScreenScene(seeded(1), mutation)).toMatchObject({ ok: false, reason });
  }, 30000);
}
