import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runMacHelperProtocolScene, simWorldScenarios } from './rtcu-native-mac-helper-protocol.js';

const seeded = (start: number) => { let n = start; return () => { n += 1; return (n % 7) / 7; }; };

test('RTCU-NATIVE-MAC-HELPER-PROTOCOL is registered in desktop and GREEN on two seeds', async () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(({ id }) => id === 'RTCU-NATIVE-MAC-HELPER-PROTOCOL')).toBe(true);
  for (const seed of [1, 2]) {
    const events: string[] = [];
    const ctx = { seed, random: seeded(seed), recorder: { event: (name: string) => { events.push(name); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['desktop.mac-hand.scene']);
  }
}, 30000);

test('mutation RED: a helper that answers one id behind never pairs a reply', async () => {
  const outcome = await runMacHelperProtocolScene(seeded(1), 'id-shift');
  expect(outcome).toMatchObject({ ok: false, reason: 'reply-id-paired' });
}, 30000);

test('mutation RED: a password row the helper fails to flag secure leaks its value', async () => {
  const outcome = await runMacHelperProtocolScene(seeded(1), 'secure-unflagged');
  expect(outcome).toMatchObject({ ok: false, reason: 'password field value never leaves the client' });
}, 30000);
