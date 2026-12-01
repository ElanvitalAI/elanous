// M13–M18 through the kernel-free path: each scenario runs against freshly created devices and must give the literal outcome
// recorded in sim-world-expect.json (green → ok, red → the literal redReason). Expectations here are literals (rule 11).
import { expect, test } from 'bun:test';
import { simWorldDevices, simWorldScenarios } from './lifecycle-devices.js';
import type { SimWorldScenarioContext } from '../types.js';

const NO_GRADE = 'surface-events: m0~m4 등급 API·적중 계수 없음 — recall_count 만 있다';
const EXPECTED: Record<string, string> = { M13: 'ok', M16: 'ok', M17: 'ok', M18: 'ok', M14: NO_GRADE, M15: NO_GRADE };

for (const [id, want] of Object.entries(EXPECTED)) {
  test(`${id} → ${want === 'ok' ? 'green' : 'red for its literal reason'}`, async () => {
    const scenario = simWorldScenarios.find(row => row.id === id)!;
    const made = new Map<string, unknown>();
    for (const name of scenario.devices ?? []) made.set(name, await simWorldDevices.find(def => def.id === name)!.create({} as never));
    const ctx = { device: (name: string) => made.get(name) } as unknown as SimWorldScenarioContext;
    const outcome = await scenario.run(ctx);
    expect(outcome.ok ? 'ok' : outcome.reason).toBe(want);
  });
}

test('replay: M17 twice gives a byte-identical store snapshot', async () => {
  const scenario = simWorldScenarios.find(row => row.id === 'M17')!;
  const run = async () => {
    const device = await simWorldDevices.find(def => def.id === 'D17-WRITER')!.create({} as never);
    await scenario.run({ device: () => device } as unknown as SimWorldScenarioContext);
    return (device as { store: { snapshot(): string } }).store.snapshot();
  };
  expect(await run()).toBe(await run());
});
