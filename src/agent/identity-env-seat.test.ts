import { describe, expect, test } from 'bun:test';
import { buildPtyEnv, identityEnv } from './identity-env.js';
import { resetCapturedEnvForTesting, setCapturedEnvForTesting } from '../shell-env-bootstrap.js';
import { shellChildEnv } from '../shell-runner/child-env.js';

describe('seat identity across tool child boundaries', () => {
  test('ignores stale captured seats but preserves current and explicit values', () => {
    setCapturedEnvForTesting({ PATH: '/usr/bin:/bin', ELANOUS_TRACK: 'STALE_TRACK', ELANOUS_SEAT: 'STALE_SEAT' });
    try {
      const absent = buildPtyEnv({}, {});
      expect(absent.ELANOUS_TRACK).toBeUndefined();
      expect(absent.ELANOUS_SEAT).toBeUndefined();
      expect(absent.PATH).toBe('/usr/bin:/bin');
      const current = buildPtyEnv({}, { ELANOUS_TRACK: 'TC', ELANOUS_SEAT: 'TC-H-CX-7' });
      expect(current.ELANOUS_TRACK).toBe('TC');
      expect(current.ELANOUS_SEAT).toBe('TC-H-CX-7');
      const explicit = buildPtyEnv({ ELANOUS_TRACK: 'CALLER', ELANOUS_SEAT: 'CALLER-SEAT' }, {});
      expect(explicit.ELANOUS_TRACK).toBe('CALLER');
      expect(explicit.ELANOUS_SEAT).toBe('CALLER-SEAT');
    } finally {
      resetCapturedEnvForTesting();
    }
  });
  test('preserves both explicit parent seat values', () => {
    const child = identityEnv({ ELANOUS_TRACK: 'OP', ELANOUS_SEAT: 'OP' });
    expect(child.ELANOUS_TRACK).toBe('OP');
    expect(child.ELANOUS_SEAT).toBe('OP');
    const shell = shellChildEnv(child);
    expect(shell.ELANOUS_TRACK).toBe('OP');
    expect(shell.ELANOUS_SEAT).toBe('OP');
  });
  test('does not invent either value when absent', () => {
    const child = identityEnv({});
    expect(child.ELANOUS_TRACK).toBeUndefined();
    expect(child.ELANOUS_SEAT).toBeUndefined();
    const shell = shellChildEnv(child);
    expect(shell.ELANOUS_TRACK).toBeUndefined();
    expect(shell.ELANOUS_SEAT).toBeUndefined();
  });
});
