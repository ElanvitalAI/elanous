// SPOT-KEY-BACKENDS: the relay ledger names the codex account whose token the turn really used — the real codex client, fake tokens and network.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { getProviderForConfig } from '../../llm.js';
import { saveTokens } from '../../oauth/store.js';
import type { UserConfig } from '../../user-config/types.js';
import { withFakeFetchDevice } from '../../ux-sim/fake-fetch.js';
import { RelayAdmission } from './admission.js';
import { loadRelayPolicy } from './policy.js';
import { accountMark, onCodexAccount } from './codex-accounts.js';
import { makeBrainRelayHandler, type RelayAuditRow } from './server.js';

test('a relayed codex turn is written with the account whose token went out', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-codex-account-')), env = { ...process.env };
  try {
    for (const d of ['xdg/elanous', 'codex-home', 'home-team', 'home-third']) mkdirSync(join(root, d), { recursive: true });
    Object.assign(process.env, { XDG_CONFIG_HOME: join(root, 'xdg'), CODEX_HOME: join(root, 'codex-home'), ELANOUS_SUPPRESS_XDG_WARNING: '1', ELANOUS_LLM_MODE: 'real' });
    delete process.env.ELANOUS_RUN_ID;
    setElanousConfigDir(root);
    for (const name of ['team', 'third']) saveTokens(`openai-codex:${name}`, { accessToken: `fake-access-${name}`, refreshToken: `fake-refresh-${name}`, expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer' },
      { authMode: 'chatgpt', mirrorCodex: false, codexHome: join(root, `home-${name}`) }, join(root, 'auth.json'));
    const { policy } = loadRelayPolicy(join(import.meta.dir, '../../../graphs/policies/llm/mix.yaml')), rows: RelayAuditRow[] = [], used: string[] = [];
    const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'the-shared-hq-key', tailnetPeer: () => '100.64.0.1',
      refOf: () => ({ ref: 'gpt-6.1-terra', provider: 'openai-codex' }),
      provider: (ref, provider, account) => {
        const p = getProviderForConfig({ llm: { provider, model: ref } } as unknown as UserConfig);
        return account ? onCodexAccount(p, account) : p;
      },
      account: () => process.env.ELANOUS_CODEX_ACCOUNT ? null : { account: 'third' }, endSession: () => 0, record: r => { rows.push(r); },
      shipMission: async () => ({ ok: true, head: 'x', url: 'x' }), spotNotice: async () => ({ ok: true }),
      pullPregateEnvelope: async () => ({ ok: true, envelope: null }), uploadPregateReceipt: async () => ({ ok: true, already: false, collected: true }) });
    await withFakeFetchDevice([{ url: 'https://chatgpt.com/backend-api/codex/responses', method: 'POST', response: request => {
      used.push(String(request.headers.authorization ?? request.headers.Authorization).replace('Bearer fake-access-', ''));
      return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    } }], async () => {
      for (const name of ['third', 'team', undefined]) {
        if (name) process.env.ELANOUS_CODEX_ACCOUNT = name; else delete process.env.ELANOUS_CODEX_ACCOUNT;
        const r = await handler.handle(new Request('http://100.64.0.9/v1/brain/relay', { method: 'POST', headers: { authorization: 'Bearer the-shared-hq-key' },
          body: JSON.stringify({ capsule: `c-${name}`, backend: 'codex', messages: [{ role: 'user', content: 'x' }] }) }));
        await r.text();
        expect([r.status, rows.at(-1)?.error]).toEqual([200, undefined]);
      }
    });
    expect(used).toEqual(['third', 'team', 'third']);   // the last: no name in the process, the relay's own choice for that conversation
    expect(rows.map(r => [r.backend, r.account, r.outcome])).toEqual(['third', 'team', 'third'].map(n => ['codex', accountMark(n), 'ok']));
    expect(JSON.stringify(rows)).not.toContain('fake-access');
  } finally {
    resetElanousConfigDir();
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
    rmSync(root, { recursive: true, force: true });
  }
});
