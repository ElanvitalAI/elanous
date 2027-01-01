import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import type { SimWorldRecorder, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PROMISE-KEPT-ELAN-SIM-WEAVE-PLAY-LINK.js';

test('PROMISE-KEPT-ELAN-SIM-WEAVE-PLAY-LINK', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const context: SimWorldScenarioContext = {
    world: 'elan',
    scenarioId: simWorldScenarios[0]!.id,
    engine: 'legacy',
    seed: 1,
    universeRoot: mkdtempSync(join(tmpdir(), 'elan-sim-weave-play-link-')),
    random: () => 0.5,
    device: () => { throw new Error('unexpected device'); },
    readProduct: () => { throw new Error('unexpected product read'); },
    recorder: { event: (name: string, data: Readonly<Record<string, unknown>> | undefined) => events.push({ name, data }) } as unknown as SimWorldRecorder,
  };
  const result = await simWorldScenarios[0]!.run(context);
  expect(result).toEqual({ ok: true });
  expect(events).toEqual([{ name: 'elan-sim-weave-play-link', data: { seeds: 3, receipts: 1, defaultSet: 'shared' } }]);
});
