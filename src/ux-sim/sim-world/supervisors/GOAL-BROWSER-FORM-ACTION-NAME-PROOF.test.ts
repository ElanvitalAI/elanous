import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-BROWSER-FORM-ACTION-NAME-PROOF.js';

test('a form with a control named action still accepts agent input', async () => {
  expect(await simWorldScenarios[0]!.run({} as never)).toEqual({ ok: true });
});
