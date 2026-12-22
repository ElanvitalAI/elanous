import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { parse } from 'yaml';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyCodexCliHome, CODEX_PROVIDER_ID, type LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { CODEX_LEASE_REMOTE_DIR } from '../../../secret/codex-cli-mirror.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { buildLoaded } from '../../../kit/resource-facts/llm-accounts.js';
import { decideLlmAccounts } from '../../../kit/resource-facts/llm-decide.js';
import { buildOverrideSet } from '../../../kit/resource-facts/llm-override.js';
import type { LlmStateEvent } from '../../../resource-ledger/llm-policy-events.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = ['rotation', 'pinned-skip', 'expired-mirror'].map<SimWorldScenario>(edge => ({
  id: `CODEX-ACCOUNT-HOME-${edge.toUpperCase()}`, title: `Policy before mirror: ${edge}`,
  async run({ recorder }) {
    const root = mkdtempSync(join(tmpdir(), 'codex-policy-'));
    try {
      const loaded = buildLoaded({ packRaw: { present: true, raw: parse(llmAccountsViewYaml(join(import.meta.dir, '../../../../graphs/policies/llm'))), error: null }, overlayRaw: { present: false, raw: null, error: null }, packPath: 'fixture', overlayPath: 'none', changedAtMs: 0 });
      if (!loaded.pack) throw Error(loaded.errors.join(';'));
      const names = loaded.pack!.providers[CODEX_PROVIDER_ID]!.order;
      const paid = names.find(n => loaded.pack!.providers[CODEX_PROVIDER_ID]!.accounts[n]!.credits === true)!;
      const other = names.find(n => n !== paid)!;
      const now = new Date();
      const providers: Record<string, unknown> = {};
      const homes: Record<string, string> = {};
      // Mirror format reserves the primary directory for the unqualified provider entry.
      for (const name of names) {
        const primary = name === 'default';
        const home = join(root, CODEX_LEASE_REMOTE_DIR, primary ? 'codex-default' : `codex-accounts/${name}`);
        homes[name] = home;
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'synthetic-access' } }));
        providers[primary ? CODEX_PROVIDER_ID : `${CODEX_PROVIDER_ID}:${name}`] = { source: 'mirror', codexHome: home, tokens: { accessToken: 'synthetic-access', expiresAt: now.getTime() + (edge === 'expired-mirror' && name === other ? -1 : 3600000) } };
      }
      writeFileSync(join(root, CODEX_LEASE_REMOTE_DIR, 'auth.json'), JSON.stringify({ providers }));
      const state: LlmStateEvent = { event: 'llm-state', by: 'GUARDIAN', at: now.toISOString(), revision: loaded.revision, phase: 'normal', phaseSince: now.toISOString(), levels: Object.fromEntries(names.map(n => [`${CODEX_PROVIDER_ID}:${n}`, { level: n === paid ? 'L3' : 'L0', since: now.toISOString() }])) };
      const override = buildOverrideSet({ by: 'GUARDIAN', scope: `${CODEX_PROVIDER_ID}:${paid}`, action: 'skip', why: 'synthetic burn protection', now }, loaded.pack!.overrides.defaultHours, []);
      if ('error' in override) throw Error(override.error);
      const decision = decideLlmAccounts({ loaded, state, events: edge === 'pinned-skip' ? [override.event] : [], now });
      const ports: LiveCodexHomePorts = { decision: () => decision, accounts: () => [], pace: () => ({}), hasLogin: () => false, home: () => root };
      const env: Record<string, string | undefined> = { HOME: root, CODEX_HOME: homes[paid] };
      let refused = '';
      try { applyCodexCliHome(env, { HOME: root, ...(edge === 'pinned-skip' ? { ELANOUS_CODEX_ACCOUNT: paid } : {}) }, ports); }
      catch (e) { refused = String(e); }
      const ok = edge === 'pinned-skip' ? refused.includes('synthetic burn protection') && env.CODEX_HOME === homes[paid]
        : !refused && env.ELANOUS_CODEX_ACCOUNT !== paid && (edge !== 'expired-mirror' || env.ELANOUS_CODEX_ACCOUNT !== other);
      recorder.event('account-home', { edge, account: env.ELANOUS_CODEX_ACCOUNT, refused });
      return ok ? { ok: true } : { ok: false, reason: 'Policy/mirror contract violated', diff: JSON.stringify({ edge, env, refused }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
