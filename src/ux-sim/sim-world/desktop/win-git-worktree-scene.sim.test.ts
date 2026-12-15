import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-git-worktree-scene.js';

test('WIN-GIT-WORKTREE-SCENE scenes pass through the real Git runner and createWorktree', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['git.worktree.bundled', 'git.worktree.edges']);
});
