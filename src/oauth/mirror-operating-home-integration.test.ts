import { expect, mock, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as os from 'node:os';
import { join } from 'node:path';

// mock.module is process-global, so never install it in the surrounding test runner.
if (!process.env.OAUTH_MIRROR_FIXTURE_CHILD) {
  test('isolated saveTokens mirror regression', () => {
    const child = Bun.spawnSync([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, OAUTH_MIRROR_FIXTURE_CHILD: '1' },
      stdout: 'pipe', stderr: 'pipe',
    });
    expect(child.exitCode, child.stderr.toString()).toBe(0);
  });
} else test('saveTokens protects fake operating homes for env and explicit mirror paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oauth-mirror-integration-'));
  const operatingHome = join(root, 'operator');
  const redirectedHome = join(root, 'redirected');
  const oldHome = process.env.HOME;
  const oldCodex = process.env.CODEX_HOME;
  const oldNodeEnv = process.env.NODE_ENV;
  const oldAccount = process.env.ELANOUS_CODEX_ACCOUNT;
  const oldAccountHome = process.env.ELANOUS_CODEX_ACCOUNT_HOME;
  try {
    mkdirSync(operatingHome, { recursive: true });
    mkdirSync(redirectedHome, { recursive: true });
    const userInfo = os.userInfo;
    mock.module('node:os', () => ({ ...os, userInfo: () => ({ ...userInfo(), homedir: operatingHome }) }));
    process.env.HOME = redirectedHome;
    process.env.NODE_ENV = 'test';
    delete process.env.ELANOUS_CODEX_ACCOUNT;
    delete process.env.ELANOUS_CODEX_ACCOUNT_HOME;
    const { saveTokens } = await import('./store.js');
    const tokens = { accessToken: 'fake-access', refreshToken: 'fake-refresh', idToken: 'e30.eyJjaGF0Z3B0X2FjY291bnRfaWQiOiJmaXh0dXJlIn0.sig', expiresAt: null };
    const store = join(root, 'store', 'auth.json');
    for (const account of ['.codex', '.codex-team']) {
      const home = join(operatingHome, account);
      mkdirSync(home, { recursive: true });
      const auth = join(home, 'auth.json');
      const sentinel = '{"fixture":"unchanged"}\n';
      writeFileSync(auth, sentinel);
      const alias = join(root, `alias-${account}`);
      symlinkSync(home, alias);
      for (const [index, target] of [home, alias].entries()) {
        process.env.CODEX_HOME = target;
        expect(() => saveTokens('openai-codex', tokens, { authMode: 'chatgpt' }, `${store}-${account}-${index}-env`)).toThrow();
        expect(readFileSync(auth, 'utf8')).toBe(sentinel);
        process.env.CODEX_HOME = join(redirectedHome, 'safe-env');
        expect(() => saveTokens('openai-codex', tokens, { authMode: 'chatgpt', codexHome: target }, `${store}-${account}-${index}-explicit`)).toThrow();
        expect(readFileSync(auth, 'utf8')).toBe(sentinel);
      }
    }
    process.env.CODEX_HOME = join(redirectedHome, '.codex');
    expect(saveTokens('openai-codex', tokens, { authMode: 'chatgpt' }, join(root, 'safe-store', 'auth.json')).codexMirrorResult).toBe('written');
    expect(JSON.parse(readFileSync(join(process.env.CODEX_HOME, 'auth.json'), 'utf8')).tokens.access_token).toBe('fake-access');
  } finally {
    mock.restore();
    for (const [key, value] of Object.entries({ HOME: oldHome, CODEX_HOME: oldCodex, NODE_ENV: oldNodeEnv, ELANOUS_CODEX_ACCOUNT: oldAccount, ELANOUS_CODEX_ACCOUNT_HOME: oldAccountHome })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
