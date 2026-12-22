import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-RECIPE-TO-BROWSER-UNIFY-PROOF.js';

test('recipe@1 dispatches web → screen → web and stops on mismatch', async () => {
  const events: unknown[] = [];
  const context = { universeRoot: tmpdir(), recorder: { event: (_: string, data: unknown) => events.push(data) } };
  expect(await simWorldScenarios[0]!.run(context as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([{ completed: ['web', 'screen', 'web'], mismatchStopsTail: true, nativeGate: true, modelCalls: 0 }]);
}, 20000);
