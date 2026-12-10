// WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-3 — focused shard test: literal assertions for all four
// contract scenes through the real exported entrypoints (scenario module + sim-world expect table).
import { describe, expect, test } from 'bun:test';
import { simWorldScenarios as allScenarios } from './watch-pregate-receipt-stale-3.js';

describe('WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-3: four contract scenes through real entrypoints', () => {
  test('scenario is registered with its SIM-WORLD id', () => {
    expect(allScenarios.length).toBe(1);
    expect(allScenarios[0]!.id).toBe('SUP-WATCH-PREGATE-RECEIPT-STALE-3');
  });

  test('all four scenes return literal green outcomes (fresh, stale, host-unreachable, synthetic stale event)', async () => {
    const events: { category: string; payload: unknown }[] = [];
    const recorder = {
      event: (category: string, payload: unknown) => { events.push({ category, payload }); },
    };
    const result = await allScenarios[0]!.run({ recorder } as never);
    expect(result.ok).toBe(true);
    const recorded = events.find((e) => e.category === 'sup:watch-pregate-receipt-stale-3');
    expect(recorded).toBeDefined();
    const scenes = (recorded!.payload as { scenes: string[] }).scenes;
    expect(scenes).toHaveLength(4);
    expect(scenes[0]).toBe('fresh:satisfied+closed');
    expect(scenes[1]).toBe('stale:pending+open+stale-receipt');
    expect(scenes[2]).toBe('host-unreachable:rejected');
    expect(scenes[3]).toBe('synthetic-stale-event:open+stale-receipt');
  });
});
