import { expect, test } from 'bun:test';
import { buildPtyEnv, identityEnv } from './identity-env.js';
import { resetCapturedEnvForTesting, setCapturedEnvForTesting } from '../shell-env-bootstrap.js';

test('fleet capsule PTY retains provenance without inheriting credential path overrides', () => {
  const captured = { PATH: '/usr/bin', CODEX_HOME: '/fixture/codex', ELANOUS_REMOTE_CODEX_MIRROR_PATH: '/fixture/auth.json' };
  setCapturedEnvForTesting(captured);
  try {
    const scope = { ELANOUS_STATE_DIR: '/fixture/capsule/.elanous-test', ELANOUS_STATE_DIR_SOURCE: 'derived' };
    const accessOnly = { ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1' };
    const fleet = { ...accessOnly, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' };
    expect(identityEnv({ ...scope, ...fleet, ...captured })).toEqual({ ...scope, ...accessOnly });
    const child = buildPtyEnv(scope, fleet);
    expect(child).toMatchObject({ ...scope, ...accessOnly, PATH: '/usr/bin' });
    expect(child.CODEX_HOME).toBeUndefined();
    expect(child.ELANOUS_REMOTE_CODEX_MIRROR_PATH).toBeUndefined();
    expect(buildPtyEnv(scope, accessOnly)).toMatchObject(captured);
    expect(buildPtyEnv(scope, { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' })).toMatchObject(captured);
  } finally {
    resetCapturedEnvForTesting();
  }
});
