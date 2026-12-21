import { expect, test } from 'bun:test';
import { isolateReviewState } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REVIEW-VIA-BODY-DOOR.js';

const state = isolateReviewState();
test('review body parity and incomplete turns', async () => {
  const ctx = { universeRoot: state.root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30000);
