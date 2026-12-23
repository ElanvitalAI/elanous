import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-EXT-SAVE-AS-STEP-PROOF.js';

test('side-panel click → worker → paired hub → persisted recipe@1 row', async () => {
  const events: unknown[] = [];
  const ctx = { universeRoot: tmpdir(), recorder: { event: (_: string, data: unknown) => events.push(data) } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([{ rows: 1, refusedUnshared: true }]);
}, 10000);
