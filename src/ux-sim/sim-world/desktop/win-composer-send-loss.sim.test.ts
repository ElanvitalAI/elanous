import { expect, test } from 'bun:test';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runHomeComposer, simWorldScenarios } from './win-composer-send-loss.js';

function sceneContext(events: string[]): SimWorldScenarioContext {
  const scenarioId = simWorldScenarios[0]!.id;
  const world = { world: 'desktop', engine: 'legacy', seed: 1 } as const;
  const recorder = createSimWorldRecorder({
    ...world, scenario: scenarioId, dir: 'win-composer-sim',
    fs: { mkdir() {}, write() {} },
  });
  const record = recorder.event;
  recorder.event = (kind, data) => { events.push(kind); record(kind, data); };
  return {
    ...world, scenarioId, universeRoot: 'win-composer-sim', recorder, random: () => 0.5,
    device: (id) => { throw new Error(`Unexpected device: ${id}`); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
}

test('WIN-COMPOSER-SEND-LOSS: one Windows Home Enter starts one Chat turn', async () => {
  const events: string[] = [];
  expect(await simWorldScenarios[0]!.run(sceneContext(events))).toEqual({ ok: true });
  expect(events).toEqual(['desktop.home-composer.done-when']);
});

test('the Home Send button starts one Chat turn with the original text', async () => {
  expect(await runHomeComposer(sceneContext([]), 'click')).toEqual({ ok: true });
});
