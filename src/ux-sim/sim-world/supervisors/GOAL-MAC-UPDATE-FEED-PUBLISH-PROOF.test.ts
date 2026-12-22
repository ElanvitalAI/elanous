import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-MAC-UPDATE-FEED-PUBLISH-PROOF.js';
test('Mac feed publish → updater → doctor; missing platform and unverified artifacts fail', async () => {
  expect(await simWorldScenarios[0]!.run()).toEqual({ ok: true });
});
