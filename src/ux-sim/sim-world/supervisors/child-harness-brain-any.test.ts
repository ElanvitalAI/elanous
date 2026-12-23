import { expect, test } from 'bun:test';
import { runBrainScene, simWorldScenarios } from './child-harness-brain-any.js';
test.each([...simWorldScenarios])('$id', async ({ id }) => {
  expect(await runBrainScene(id)).toEqual({ ok: true });
}, 120_000);
