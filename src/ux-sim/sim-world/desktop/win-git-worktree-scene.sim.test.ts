import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './win-git-worktree-scene.js';

test('WIN-GIT-WORKTREE-SCENE scenes pass through the real Git runner and createWorktree', async () => {
  const events: string[] = [];
  const recorder = { ...createSimWorldRecorder({ dir: '', world: 'desktop', scenario: 'test', engine: 'legacy', seed: 1 }), event(name: string) { events.push(name); } };
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['git.worktree.bundled', 'git.worktree.edges']);
});
