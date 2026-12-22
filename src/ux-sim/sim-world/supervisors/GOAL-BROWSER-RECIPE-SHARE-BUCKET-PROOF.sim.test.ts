import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './GOAL-BROWSER-RECIPE-SHARE-BUCKET-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const events: unknown[] = [];
  expect(await scene.run({ universeRoot: tmpdir(), recorder: {
    event: (_: string, data: unknown) => { events.push(data); },
  } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([{ scene: scene.id, permissionsSeparated: true }]);
});
