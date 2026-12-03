// TEST-ISOLATION-HOLES (12-03) — the home-relative stores resolve through the one resolver at call time.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testPinnedUserHome, userHomeDir } from './resolve.js';
import { grokAuthFilePath } from '../grok/credential.js';
import { defaultHistoryDbPath } from '../budget/history-store.js';
import { __resetIdentityForTests, getOrCreateElanousId } from '../mss/identity-store.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { existsSync } from 'node:fs';

const priorState = process.env.ELANOUS_STATE_DIR;
afterEach(() => {
  if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorState;
  resetElanousConfigDir();
  __resetIdentityForTests();
});

describe('userHomeDir — pinned only inside the pinning process', () => {
  test('under bun test the preload pinned an empty temp home for this pid', () => {
    expect(process.env.ELANOUS_TEST_USER_HOME_PID).toBe(String(process.pid));
    expect(userHomeDir().startsWith(tmpdir())).toBe(true);
    expect(grokAuthFilePath()).toBe(join(userHomeDir(), '.grok', 'auth.json'));
  });

  test('a pin carried into another pid (a spawned child) is ignored', () => {
    const env = { ELANOUS_TEST_USER_HOME: '/tmp/pinned-by-parent', ELANOUS_TEST_USER_HOME_PID: '1' } as NodeJS.ProcessEnv;
    expect(testPinnedUserHome(env)).toBeUndefined();
    const own = { ELANOUS_TEST_USER_HOME: '/tmp/pinned-here', ELANOUS_TEST_USER_HOME_PID: String(process.pid) } as NodeJS.ProcessEnv;
    expect(testPinnedUserHome(own)).toBe('/tmp/pinned-here');
    expect(userHomeDir(own)).toBe('/tmp/pinned-here');
  });
});

describe('stores that used to capture a home literal at import', () => {
  test('budget history db lives under the state root read at call time', () => {
    process.env.ELANOUS_STATE_DIR = '/tmp/holes-state-a';
    expect(defaultHistoryDbPath()).toBe('/tmp/holes-state-a/budget/history.sqlite');
    process.env.ELANOUS_STATE_DIR = '/tmp/holes-state-b';
    expect(defaultHistoryDbPath()).toBe('/tmp/holes-state-b/budget/history.sqlite');
  });

  test('identity.json is written under the config dir, not a home literal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'holes-identity-'));
    try {
      setElanousConfigDir(dir);
      __resetIdentityForTests();
      const id = getOrCreateElanousId();
      expect(id).toHaveLength(26);
      expect(existsSync(join(dir, 'identity.json'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
