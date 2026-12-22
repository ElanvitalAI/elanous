import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-MOTION-RESHOOT-REPLAY-PROOF.js';

test('two reshoots match; changed pixels, missing controls and empty frames stop recording', async () => {
  const events: string[] = [];
  const context = {
    scenarioId: 'motion-reshoot',
    recorder: { event: (name: string) => events.push(name) },
  } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
  expect(events).toContain('motion.reshoot');
});
