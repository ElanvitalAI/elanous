import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveChatgptAccounts } from '../cli/ai-connect-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { detectConnections, loadAiConnectPolicy, type AiConnectDeps } from './ai-connect.js';

const policy = loadAiConnectPolicy();
const macClean = (): AiConnectDeps => ({
  platform: 'darwin', env: {}, home: '/Users/person', exists: () => false, loginState: async () => 'not-installed',
  vaultIds: async () => [], shellEnvNames: async () => [], totalMemoryGb: () => 16,
});


// CODEX-CLI-ALONE-IS-AI — a real call in an empty home with only the Codex CLI's ChatGPT login was answered (12-27 05:06), while the
// list said «0 found» and Continue led to the «no AI» page.
test('a Codex CLI sign-in alone is one AI found, and the same ChatGPT account signed in twice is still one', async () => {
  const count = async (cli: 'signed-in' | 'api-key' | 'out', own: 'signed-in' | 'out', accounts?: { elanous: string[]; cli: string | null }) => {
    const r = await detectConnections({ ...macClean(), loginState: async (p) => (p.id === 'codex' ? cli : 'not-installed'),
      chatgptLoginState: async () => own, ...(accounts ? { chatgptAccounts: async () => accounts } : {}) }, policy);
    return { found: r.plan.found, to: r.plan.continueTo, notes: r.providers.find((p) => p.id === 'codex-cli')!.notes ?? [] };
  };
  expect(await count('signed-in', 'out', { elanous: [], cli: 'account-a' })).toEqual({ found: 1, to: 'ready', notes: [] });
  expect(await count('signed-in', 'signed-in', { elanous: ['account-a'], cli: 'account-a' })).toEqual({ found: 1, to: 'ready', notes: [] });
  expect(await count('signed-in', 'signed-in', { elanous: ['account-b'], cli: 'account-a' })).toEqual({ found: 2, to: 'ready', notes: [] });
  expect(await count('signed-in', 'signed-in', { elanous: ['account-b'], cli: '' })).toEqual({ found: 1, to: 'ready', notes: [] }); // not told apart
  expect(await count('signed-in', 'signed-in', { elanous: ['account-b'], cli: null })).toEqual({ found: 1, to: 'ready', notes: [] });
  // Signed in, but its login is not where Elanous can read it: not counted, and the row says why.
  const unread = await count('signed-in', 'out', { elanous: [], cli: null });
  expect([unread.found, unread.to, unread.notes.length]).toEqual([0, 'no-ai', 1]);
  expect((await count('out', 'out')).to).toBe('no-ai');
  expect((await count('api-key', 'out')).to).toBe('no-ai'); // Elanous does not read the key a CLI signed in with
});

test('the accounts are read from the two login files: named, unnamed, missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ai-accounts-'));
  const saved = process.env.CODEX_HOME;
  const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;
  const exp = 4_000_000_000; // not-policy: a synthetic expiry far ahead
  const token = (id: string) => jwt({ exp, 'https://api.openai.com/auth': { chatgpt_account_id: id } });
  const cli = (access: string) => writeFileSync(join(root, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access, refresh_token: 'synthetic' } }));
  process.env.CODEX_HOME = root;
  setElanousConfigDir(join(root, 'config'));
  try {
    expect(await liveChatgptAccounts()).toEqual({ elanous: [], cli: null });
    cli(token('account-a'));
    expect(await liveChatgptAccounts()).toEqual({ elanous: [], cli: 'account-a' });
    cli(jwt({ exp }));
    expect((await liveChatgptAccounts()).cli).toBe('');
  } finally {
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
