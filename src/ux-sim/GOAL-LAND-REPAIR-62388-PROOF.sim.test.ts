import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/canary-hold-gate-desk-refusal.js';

test('placement doors record real hold observations on both engines', async () => {
  for (const engine of ['legacy', 'graph'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'placement-hold-proof-'));
    const events: { name: string; data: unknown }[] = [];
    try {
      const scenario = simWorldScenarios[0]!;
      const result = await scenario.run({
        world: 'supervisors', universeRoot: root, scenarioId: scenario.id, seed: 1, engine,
        random: () => 0, device: () => { throw new Error('unexpected device'); },
        recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } as never,
        readProduct: () => { throw new Error('unexpected product read'); },
      });
      expect(result).toEqual({ ok: true });
      expect(events).toEqual([{ name: 'canary-hold-gate-desk-refusal', data: {
        held: { order: ['other-host'], skipped: { 'canary-host': 'canary probe hold' } },
        after: { order: ['canary-host', 'other-host'], skipped: {} },
      } }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
