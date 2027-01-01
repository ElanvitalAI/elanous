import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('importing the brain does not probe the Codex credential store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-probe-'));
  try {
    const script = `
      import { mock } from 'bun:test';
      const store = await import('./src/oauth/store.js'); let probes = 0;
      mock.module('./src/oauth/store.js', () => ({ ...store, loadTokens: (...args) => { if (new Error().stack?.includes('codexOAuthAvailable')) probes++; return null; } }));
      const { PROVIDERS } = await import('./src/llm.js');
      const before = probes; PROVIDERS['openai-codex'].available();
      console.log(JSON.stringify({ before, after: probes }));
    `;
    const child = Bun.spawn([process.execPath, '-e', script], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '', HOME: root, XDG_CONFIG_HOME: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root, CODEX_HOME: root, ELANOUS_LLM_MODE: 'real' } });
    const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, err }).toEqual({ exit: 0, err: '' });
    const result = JSON.parse(out);
    expect(result.before).toBe(0); expect(result.after).not.toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('named subscription mode does not read the mixed credential store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-no-store-'));
  try {
    const script = `
      import { mock } from 'bun:test';
      const codex = await import('./src/oauth/codex.js'); let reads = 0;
      mock.module('./src/oauth/codex.js', () => ({ ...codex, loadFreshCodexAuthState: async () => { reads++; return null; } }));
      const { PROVIDERS } = await import('./src/llm.js'); let error = '';
      try { for await (const _ of PROVIDERS['openai-codex'].streamChat([{ role:'user', content:'Question' }], { subscriptionOnly: true, requireNamedSubscription: true })) {} }
      catch (e) { error = e.message; }
      console.log(JSON.stringify({ reads, error }));
    `;
    const child = Bun.spawn([process.execPath, '-e', script], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '', HOME: root, XDG_CONFIG_HOME: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root, CODEX_HOME: root } });
    const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, err }).toEqual({ exit: 0, err: '' });
    expect(JSON.parse(out)).toEqual({ reads: 0, error: 'A named Codex subscription is required for subscription-only requests' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('codex subscription-only guards run before network without changing ordinary requests', async () => {
  // The provider module is mocked only in this child process, not in the shared Bun test runner.
  const script = `
    import { mock } from 'bun:test';
    const codex = await import('./src/oauth/codex.js');
    let named = false, authMode = 'chatgpt';
    mock.module('./src/oauth/codex.js', () => ({ ...codex, loadFreshCodexAuthState: async opts => {
      if (named) opts?.onSelectedAccount?.('openai-codex:fake', '/tmp/nonexistent-codex-store');
      return { authMode, tokens: { accessToken: 'fake-token' } };
    } }));
    const { PROVIDERS } = await import('./src/llm.js');
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('fake network reached'); };
    async function check(label, isNamed, mode, only, onResolvedAccount, requireNamedSubscription = only) {
      named = isNamed; authMode = mode; requests = 0;
      let error = '';
      try { for await (const _ of PROVIDERS['openai-codex'].streamChat([{ role: 'user', content: 'Question' }], { subscriptionOnly: only, requireNamedSubscription, subscriptionCredential: named ? async () => ({ account: 'fake', state: { authMode, tokens: { accessToken: 'fake-token' } } }) : undefined, onResolvedAccount })) {} }
      catch (e) { error = e.message; }
      return { label, error, requests };
    }
    console.log(JSON.stringify([
      await check('unnamed', false, 'chatgpt', true),
      await check('not-subscription', true, 'apikey', true),
      await check('wrong-account', true, 'chatgpt', true, name => { throw new Error('Wrong account: ' + name); }),
      await check('ordinary', true, 'apikey', false),
      await check('existing-subscription', false, 'chatgpt', true, undefined, false)
    ]));
  `;
  const root = await mkdtemp(join(tmpdir(), 'codex-subscription-'));
  try {
    const child = Bun.spawn([process.execPath, '-e', script], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '', HOME: root, XDG_CONFIG_HOME: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root, CODEX_HOME: root } });
    const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, err }).toEqual({ exit: 0, err: '' });
    const rows = JSON.parse(out);
    expect(rows.slice(0, 3)).toEqual([
      { label: 'unnamed', error: 'A named Codex subscription is required for subscription-only requests', requests: 0 },
      { label: 'not-subscription', error: 'A named Codex subscription is required for subscription-only requests', requests: 0 },
      { label: 'wrong-account', error: 'Wrong account: fake', requests: 0 },
    ]);
    expect(rows[3].label).toBe('ordinary'); expect(rows[3].error).toBe('fake network reached');
    expect(rows[4].label).toBe('existing-subscription'); expect(rows[4].error).toBe('fake network reached');
  } finally { await rm(root, { recursive: true, force: true }); }
});
