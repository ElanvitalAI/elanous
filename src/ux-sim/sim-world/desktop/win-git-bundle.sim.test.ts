import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './win-git-bundle.js';

test('product reader reports a missing file instead of an empty result', () => {
  const recorder = createSimWorldRecorder({ dir: '', world: 'desktop', scenario: 'test', engine: 'legacy', seed: 1 });
  const read = productReader(join(import.meta.dir, '../../../..'), recorder, new Set());
  expect(() => read('no-such-product-file-MAIN-TYPES-F9D3D3E4F9DF')).toThrow('product file expected an existing file');
});

test('WIN-GIT-BUNDLE scenes pass through the native daemon spawn', async () => {
  const events: string[] = [];
  const recorder = { ...createSimWorldRecorder({ dir: '', world: 'desktop', scenario: 'test', engine: 'legacy', seed: 1 }), event(name: string) { events.push(name); } };
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['git.bundle', 'git.edges']);
});
