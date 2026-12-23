import { expect, test } from 'bun:test';
import { missionCheckEnv } from './mission-blocked.js';

test('scene environment retains body runtime but never forwards login or key variables', () => {
  expect(missionCheckEnv({ PATH: '/body/bin', HOME: '/body', ELANOUS_TRACK: 'MISSION-test', API_KEY: 'secret', CODEX_HOME: '/login', ELANOUS_HAND_TOKEN: 'secret' }))
    .toEqual({ PATH: '/body/bin', HOME: '/body', ELANOUS_TRACK: 'MISSION-test' });
});
