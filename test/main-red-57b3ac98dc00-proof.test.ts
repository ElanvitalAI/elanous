import { expect, test } from 'bun:test';
import { simWorldScenarios } from '../src/ux-sim/sim-world/supervisors/GOAL-MAIN-RED-57B3AC98DC00-PROOF.js';

test('the real entry-link ratchet rejects removal of the repair', async () => {
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({
    world: 'supervisors', scenarioId: 'GOAL-MAIN-RED-57B3AC98DC00-PROOF', seed: 1,
    engine: 'graph', universeRoot: '', random: () => 0,
    recorder: { event: (_name, data) => events.push(data) },
    device: () => { throw new Error('No devices expected'); },
  });
  expect(result).toEqual({ ok: true });
  expect(events).toEqual([{ greenStatus: 0, redStatus: 1 }]);
}, 120_000);
