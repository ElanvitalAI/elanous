import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { refreshCodexTokens } from '../oauth/codex.js';
import { registerLoginStatus } from './login-status.js';

for (const [scenario, expected] of [
  ['hint', { signedIn: false, refreshable: true }],
  ['401', { signedIn: false, refreshable: false }],
  ['exception', { signedIn: false, refreshable: false }],
  ['success', { signedIn: true }],
] as const) {
  test(`login status --json with expired Codex tokens — ${scenario}`, async () => {
    const provider = 'openai-codex';
    const tokens = { accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: 1 };
    const fresh = { access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID() };
    const output: string[] = [];
    let attempts = 0;
    let saves = 0;
    const login = new Command();
    registerLoginStatus(login, {
      listAuthProviders: () => [provider],
      loadTokens: () => ({ tokens, lastRefresh: '' }),
      refreshCodexTokens: async token => {
        attempts++;
        if (scenario === 'exception') throw new Error(token);
        return refreshCodexTokens(token, {
          fetchImpl: Object.assign(async () => Response.json(fresh, { status: scenario === '401' ? 401 : 200 }),
            { preconnect: fetch.preconnect }),
        });
      },
      saveTokens: (name, next) => {
        if (name === provider && next.accessToken === fresh.access_token && next.refreshToken === fresh.refresh_token) saves++;
      },
      ui: { info: line => output.push(line), header: line => output.push(line) },
      print: line => output.push(line),
    });
    await login.parseAsync(['status', '--json', ...(scenario === 'hint' ? [] : ['--refresh'])], { from: 'user' });
    expect(attempts).toBe(scenario === 'hint' ? 0 : 1);
    expect(saves).toBe(scenario === 'success' ? 1 : 0);
    const text = output.join('\n');
    for (const value of [tokens.accessToken, tokens.refreshToken, fresh.access_token, fresh.refresh_token]) {
      expect(text.includes(value)).toBe(false);
    }
    const rows = JSON.parse(text);
    expect(typeof rows[0].signedIn).toBe('boolean');
    expect(rows).toEqual([{ provider, ...expected }]);
  });
}
