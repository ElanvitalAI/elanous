import { expect, test } from 'bun:test';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldDeviceContext, SimWorldScenarioContext } from '../types.js';
import { ghGovernorDevice } from './gh-governor-scenes.js';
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
  const ctx = { ...context, device: () => device, random: () => 0 } as SimWorldScenarioContext;
  expect(await prGuardStaleBaseScene.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{
    files: ['graph.ts'],
    hunks: [{ path: 'graph.ts', start: 1, end: 2 }],
    overlaps: [{ code: 'hunk-overlap', prs: [2], files: ['graph.ts'] }],
  }]);
});
