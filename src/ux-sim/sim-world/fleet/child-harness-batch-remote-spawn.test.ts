import { expect, test } from 'bun:test';
import { simWorldScenarios } from './child-harness-batch-remote-spawn.js';
import type { SimWorldScenarioContext } from '../types.js';

test('selected SSH host receives the harness envelope and acknowledges completion and stop', async () => {
  const scene = simWorldScenarios[0]!;
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
});
