import { expect, test } from 'bun:test';
import * as pulse from './pulse.js';
import * as credentials from '../kit/guardian-pulse/pulse-credentials.js';
import * as fuel from '../kit/guardian-pulse/pulse-fuel.js';

test('the public pulse API delegates fuel and credential readers to their feature modules', () => {
  expect(credentials).toMatchObject({
    liveCredentials: pulse.liveCredentials,
    codexHomeMeta: pulse.codexHomeMeta,
  });
  expect(fuel).toMatchObject({
    liveFuelRoutes: pulse.liveFuelRoutes,
    liveFuelPhasePorts: pulse.liveFuelPhasePorts,
  });
});
