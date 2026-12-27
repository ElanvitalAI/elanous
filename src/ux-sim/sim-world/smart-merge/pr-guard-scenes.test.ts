import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldDeviceContext, SimWorldScenarioContext } from '../types.js';
import { GH_GOV_DEVICE, ghGovernorDevice } from './gh-governor-scenes.js';
import { prGuardStaleBaseScene } from './pr-guard-scenes.js';

test('PR guard measures candidate files and hunks against the current merge base', async () => {
  const events: unknown[] = [];
  const scenarioId = prGuardStaleBaseScene.id;
  const recorder = createSimWorldRecorder({ dir: '.', world: 'smart-merge', scenario: scenarioId, engine: 'legacy', seed: 1 });
  const context: SimWorldDeviceContext = {
    world: 'smart-merge', scenarioId, engine: 'legacy', seed: 1, universeRoot: '.',
    recorder: { ...recorder, event: (_kind, data) => { events.push(data); } },
  };
  const device = await ghGovernorDevice.create(context);
  const ctx: SimWorldScenarioContext = {
    ...context,
    readProduct: path => readFileSync(path, 'utf8'),
    device: <T>(id: string): T => {
      if (id !== GH_GOV_DEVICE) throw new Error(`Unexpected device: ${id}`);
      return device as T;
    },
    random: () => 0,
  };
  expect(await prGuardStaleBaseScene.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{
    files: ['graph.ts'],
    hunks: [{ path: 'graph.ts', start: 1, end: 2 }],
    overlaps: [{ code: 'hunk-overlap', prs: [2], files: ['graph.ts'] }],
  }]);
});
