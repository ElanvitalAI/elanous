import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './GOAL-MAIN-RED-PREVENT-POSTLAND-SIM-PROOF.js';

test('combined train refuses a cross-car regression and missing suites', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: tmpdir(), recorder: { event() {} } } as never)).toEqual({ ok: true });
}, 75000);
