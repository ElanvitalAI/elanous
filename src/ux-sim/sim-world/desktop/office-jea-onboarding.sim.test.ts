import { expect, test } from 'bun:test';
import { cases, desktopScene } from './GOAL-OFFICE-JEA-ENDPOINT-ONBOARD-CARD-PROOF.js';
import { verifyJeaEndpoint } from '../../../../apps/desktop/src/office-jea-onboarding.js';

for (const kind of cases) test(`desktop JEA: ${kind}`, async () => {
  expect((await desktopScene(kind)).ok).toBe(true);
});
test('unwired W78 provider and empty policy cannot admit a member', async () => {
  expect(await verifyJeaEndpoint()).toEqual({ status: 'blocked', functions: [] });
});
