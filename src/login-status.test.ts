import { expect, test } from 'bun:test';
import { spawnElanousSync } from './instance/spawn-elanous.js';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('login status keeps human output and exposes only provider and signedIn in JSON', () => {
  const home = mkdtempSync(join(tmpdir(), 'login-status-'));
  try {
    function status(...args: string[]) {
      const result = spawnElanousSync(['--config-dir', home, 'login', 'status', ...args], {
        stateDir: home, encoding: 'utf8', env: { ...process.env, HOME: home, CODEX_HOME: join(home, 'codex') },
      });
      expect(result.status, String(result.stderr)).toBe(0);
      return String(result.stdout);
    }
    expect(JSON.parse(status('--json'))).toEqual([]);
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ version: 1, providers: {
      'openai-codex': { codexHome: home },
      anthropic: { tokens: { accessToken: 'fixture', expiresAt: null }, accountEmail: 'fixture@example.invalid' },
      gemini: { tokens: { accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: 1 } },
      google: { tokens: { accessToken: 'fixture', expiresAt: 1 } },
    } }));
    expect(JSON.parse(status('--json'))).toEqual([
      { provider: 'anthropic', signedIn: true },
      { provider: 'gemini', signedIn: false, refreshable: true },
      { provider: 'google', signedIn: false },
      { provider: 'openai-codex', signedIn: false },
    ]);
    expect(status()).toContain('(no tokens on file)');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

test('login status refreshes Codex once on request and never prints credentials', () => {
  const home = mkdtempSync(join(tmpdir(), 'login-refresh-'));
  try {
    const preload = join(home, 'fetch.js');
    const calls = join(home, 'calls');
    writeFileSync(preload, `
      import { appendFileSync } from 'node:fs';
      globalThis.fetch = async (url, init) => {
        const body = new URLSearchParams(init.body);
        appendFileSync(process.env.CALLS, body.get('grant_type') + '\\n');
        return Response.json({access_token:'new-access-fixture', refresh_token:process.env.REPLY_REFRESH, expires_in:3600},
          {status:Number(process.env.RESPONSE_CODE)});
      };
    `);
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ version: 1, providers: {
      'openai-codex': { tokens: { accessToken: 'old-access-fixture', refreshToken: 'old-refresh-fixture', expiresAt: 1 } },
      google: { tokens: { accessToken: 'other-access-fixture', refreshToken: 'other-refresh-fixture', expiresAt: 1 } },
    } }), { mode: 0o600 });
    function check(code: number, refresh: boolean, expected: { signedIn: boolean; refreshable?: boolean },
      replyRefresh = 'new-refresh-fixture') {
      writeFileSync(calls, '');
      const result = spawnElanousSync([preload, join(import.meta.dir, '../bin/elanous.mjs'), '--config-dir', home,
        'login', 'status', '--json', ...(refresh ? ['--refresh'] : [])], {
        bin: '--preload', stateDir: home, encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'test', HOME: home, CODEX_HOME: join(home, 'codex'), CALLS: calls,
          RESPONSE_CODE: String(code), REPLY_REFRESH: replyRefresh },
      });
      expect(/(?:access|refresh)-fixture/.test(String(result.stdout) + String(result.stderr))).toBe(false);
      expect(result.status).toBe(0);
      expect(readFileSync(calls, 'utf8')).toBe(refresh ? 'refresh_token\n' : '');
      expect(JSON.parse(String(result.stdout))).toEqual([
        { provider: 'google', signedIn: false, refreshable: true },
        { provider: 'openai-codex', ...expected },
      ]);
    }
    check(200, false, { signedIn: false, refreshable: true });
    for (const code of [400, 401]) check(code, true, { signedIn: false, refreshable: false });
    const before = readFileSync(join(home, 'auth.json'));
    check(200, true, { signedIn: false, refreshable: false }, '   ');
    expect(readFileSync(join(home, 'auth.json')).equals(before)).toBe(true);
    check(200, true, { signedIn: true });
    check(200, false, { signedIn: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 60000);
