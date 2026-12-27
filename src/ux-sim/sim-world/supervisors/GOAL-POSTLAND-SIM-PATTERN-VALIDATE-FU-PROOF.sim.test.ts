import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './GOAL-POSTLAND-SIM-PATTERN-VALIDATE-FU-PROOF.js';

test('train validates dormant patterns and refuses only affected regressions', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: tmpdir(), recorder: { event() {} } } as never)).toEqual({ ok: true });
}, 75000);
