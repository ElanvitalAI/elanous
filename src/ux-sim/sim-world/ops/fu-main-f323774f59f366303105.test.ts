import { expect, test } from 'bun:test';
import { buildSimChildEnv } from './fu-main-f323774f59f366303105.js';

test('simulation child env stamps provenance for its isolated state root', () => {
  const stateDir = `/tmp/sim-child-provenance-${process.pid}-${Date.now()}`;
  const env = buildSimChildEnv(stateDir, {
    ELANOUS_STATE_DIR: '/parent/state',
    ELANOUS_STATE_DIR_SOURCE: 'derived',
  });

  expect(env.ELANOUS_STATE_DIR).toBe(stateDir);
  expect(env.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');
  expect(env.ELANOUS_TRACK).toBe('MISSION-sim-test');
  expect(env.ELANOUS_TRAIN_RUNNER).toBe('0');
});
