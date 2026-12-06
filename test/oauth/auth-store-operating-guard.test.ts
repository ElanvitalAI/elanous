// CODEX-DEFAULT-TEST-LEAK (12-06) — a test under a seat/hand shell wrote the OPERATING auth store: `openai-codex`
// became `test-access-token` with `codexHome=<mkdtemp>/codex`; the temp dir vanished and the default codex account
// read «error» in `elanous usage` and was skipped by rotation for ~15 h.
// ⛔ This file never writes the real store — the guard is called directly with the path as a string.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { assertAuthStoreIsSafeUnderTest, loadTokens, operatingAuthStorePaths, saveTokens, setOperatingAuthStorePathsForTest } from '../../src/oauth/store';

let root = '';
let priorHome: string | undefined;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'auth-store-guard-')); priorHome = process.env.HOME; });
afterEach(() => {
  setOperatingAuthStorePathsForTest(undefined);
  if (priorHome === undefined) delete process.env.HOME; else process.env.HOME = priorHome;
  rmSync(root, { recursive: true, force: true });
});

describe('operating auth store guard (under the test runner)', () => {
  test('the operating store is located from the OS account, not HOME', () => {
    process.env.HOME = root;   // the leaking suite moved HOME — the guard must still see the real store
    expect(operatingAuthStorePaths()).toContain(join(userInfo().homedir, '.elanous', 'auth.json'));
  });

  test('⛔ throws for the operating store paths (no write happens)', () => {
    for (const real of operatingAuthStorePaths()) {
      expect(() => assertAuthStoreIsSafeUnderTest(real)).toThrow(/operating auth store/);
    }
  });

  test('a temp store is written normally', () => {
    const path = join(root, 'auth.json');
    expect(() => assertAuthStoreIsSafeUnderTest(path)).not.toThrow();
    saveTokens('openai-codex', { accessToken: 'a', refreshToken: 'r', expiresAt: null }, { mirrorCodex: false, codexHome: join(root, 'codex') }, path);
    expect(loadTokens('openai-codex', path)?.codexHome).toBe(join(root, 'codex'));
  });

  test('⛔ the real write path (saveTokens → writeStore) refuses an «operating» store and leaves it unchanged', () => {
    const operating = join(root, 'operating', 'auth.json');
    const original = '{"version":1,"providers":{"openai-codex":{"tokens":{"accessToken":"real","refreshToken":"real-r","expiresAt":null}}}}\n';
    rmSync(join(root, 'operating'), { recursive: true, force: true });
    mkdirSync(join(root, 'operating'), { recursive: true });
    writeFileSync(operating, original);
    setOperatingAuthStorePathsForTest([operating]);
    expect(() => saveTokens('openai-codex', { accessToken: 'test-access-token', refreshToken: 'r', expiresAt: null },
      { mirrorCodex: false, codexHome: join(root, 'codex') }, operating)).toThrow(/operating auth store/);
    expect(readFileSync(operating, 'utf8')).toBe(original);
  });
});
