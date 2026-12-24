// Post-land path-contact review: replay the OAuth candidate path and the relay's real authorization boundary.
// Scope and closure rationale: 내부 문서 `SECURITY-FU-52793`.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { getProviderForConfig } from '../../../llm.js';
import type { UserConfig } from '../../../user-config/types.js';
import { withFakeFetchDevice } from '../../fake-fetch.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { onCodexAccount } from '../../../llm/brain-relay/codex-accounts.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { buildOverrideSet } from '../../../kit/resource-facts/llm-override.js';
import { writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { codexAccountsNow } from '../../../oauth/codex-account-store.js';
import { saveTokens } from '../../../oauth/store.js';
import { simWorldScenarios as relayScenes } from '../supervisors/RELAY-CODEX-PER-MEMBER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-52793-PROOF',
  title: 'Synthetic replay of relay account selection and OAuth candidates',
  async run(ctx) {
    const env = { ...process.env };
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, 'security-52793');
    try {
      mkdirSync(join(root, 'team'), { recursive: true });
      mkdirSync(join(root, 'third'), { recursive: true });
      setElanousConfigDir(root);
      Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', XDG_CONFIG_HOME: root, CODEX_HOME: join(root, 'default'), ELANOUS_LLM_MODE: 'real',
        LLM_ACCOUNT_POLICY_PACK: join(root, 'absent.yaml'), RESOURCE_FACTS_LEDGER: join(root, 'ledger.jsonl') });
      delete process.env.ELANOUS_CODEX_ACCOUNT;
      const path = join(root, 'auth.json');
      for (const name of ['team', 'third']) saveTokens(`openai-codex:${name}`,
        { accessToken: `synthetic-${name}`, refreshToken: 'synthetic-refresh', expiresAt: Date.now() + 3600000, tokenType: 'Bearer' },
        { mirrorCodex: false, codexHome: join(root, name) }, path);
      writeQuotaSignal(undefined, 1, join(root, 'team'));
      writeQuotaSignal(undefined, 1, join(root, 'third'));
      const rows = codexAccountsNow(path);
      assert.deepEqual(rows.map(r => [r.name, r.unhealthy]).sort(), [['team', false], ['third', false]]);
      ctx.recorder.event('oauth-candidate-replay', { names: rows.map(r => r.name).sort() });
      // The check scores path contact, not a demonstrated exploit. Review the concrete boundary: even when the relay
      // chooses a banned login, the real Codex provider must reject it before any outbound credential use.
      const packDir = join(import.meta.dir, '../../../../graphs/policies/llm');
      writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml(packDir));
      const ban = buildOverrideSet({ by: 'OP', scope: 'openai-codex:team', action: 'skip', why: 'synthetic security review ban', now: new Date() }, 24, []);
      if ('error' in ban) throw new Error(ban.error);
      writeFileSync(join(root, 'ledger.jsonl'), `${JSON.stringify(ban.event)}\n`);
      Object.assign(process.env, { LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'absent-overlay.yaml') });
      resetLlmAccountPackCache(); resetLlmDecisionCache();
      const { policy } = loadRelayPolicy(join(packDir, 'mix.yaml'));
      const audit: RelayAuditRow[] = [], outgoing: string[] = [];
      let picked = 'team';
      const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'synthetic-relay-key', tailnetPeer: () => '100.64.0.7',
        refOf: () => ({ ref: catalogRouteModelId('terra'), provider: 'openai-codex' }),
        provider: (ref, provider, account) => {
          const p = getProviderForConfig({ llm: { provider, model: ref } } as unknown as UserConfig);
          return account ? onCodexAccount(p, account) : p;
        }, account: () => ({ account: picked }), endSession: () => 0, record: r => { audit.push(r); } });
      await withFakeFetchDevice([{ url: 'https://chatgpt.com/backend-api/codex/responses', method: 'POST', response: request => {
        outgoing.push(String(request.headers.authorization ?? request.headers.Authorization));
        return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      } }], async () => {
        const turn = async (capsule: string) => {
          const response = await handler.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: 'Bearer synthetic-relay-key' },
            body: JSON.stringify({ capsule, backend: 'codex', messages: [{ role: 'user', content: 'x' }] }) }));
          return { status: response.status, body: await response.text() };
        };
        const refused = await turn('banned');
        assert.equal(outgoing.length, 0);
        assert.equal(refused.body.includes('synthetic security review ban'), false);
        assert.equal(audit.at(-1)?.outcome, 'error');
        assert.ok(audit.at(-1)?.error?.includes('synthetic security review ban'));
        picked = 'third';
        const allowed = await turn('allowed');
        assert.equal(allowed.status, 200);
        assert.deepEqual(outgoing, ['Bearer synthetic-third']);
        assert.equal(audit.at(-1)?.outcome, 'ok');
      });
      ctx.recorder.event('authorization-boundary', { bannedOutbound: 0, permittedOutbound: 1 });
      const relay = await relayScenes[0]!.run(ctx);
      assert.deepEqual(relay, { ok: true });
      ctx.recorder.event('relay-regression', { result: 'ok' });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: 'synthetic relay replay', diff: String(e).replace(/\n/g, ' | ') };
    } finally {
      resetLlmAccountPackCache(); resetLlmDecisionCache();
      if (old === undefined) resetElanousConfigDir(); else setElanousConfigDir(old, source);
      for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
      Object.assign(process.env, env);
    }
  },
}];
