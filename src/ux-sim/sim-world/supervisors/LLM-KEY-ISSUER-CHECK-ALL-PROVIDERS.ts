// LLM-KEY-ISSUER-CHECK-ALL-PROVIDERS — a key saved in the wrong company's slot is never sent, whichever way the provider was picked.
// Review of #50270: the check covered providers built from the config; the ones picked by name or by auto selection sent the key.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _resetKeyCacheForTests } from '../../../config.js';
import { TEST_USER_HOME_ENV, TEST_USER_HOME_PID_ENV } from '../../../instance/resolve.js';
import { getProvider, getProviderForConfig, PROVIDERS, type LLMProvider } from '../../../llm.js';
import type { UserConfig } from '../../../user-config/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FOREIGN = 'sk-or-synthetic'; // OpenRouter's public key format
const CASES = [
  { name: 'openai', slot: 'OPENAI_API_KEY', own: 'sk-proj-synthetic', host: 'api.openai.com' },
  { name: 'anthropic', slot: 'ANTHROPIC_API_KEY', own: 'sk-ant-synthetic', host: 'api.anthropic.com' },
  { name: 'gemini', slot: 'GEMINI_API_KEY', own: 'AIza-synthetic', host: 'generativelanguage.googleapis.com' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LLM-KEY-ISSUER-CHECK-ALL-PROVIDERS',
  title: 'A key saved in the wrong slot is never sent, by name, by auto selection or from the config',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'keys-'));
    const home = join(dir, 'home');
    const names = [...CASES.map(c => c.slot), 'GOOGLE_API_KEY', 'ELANOUS_KEY_CACHE_DIR', 'ELANOUS_LLM_MODE', 'ELANOUS_KEEP_ENV_KEYS', 'CODEX_HOME', TEST_USER_HOME_ENV, TEST_USER_HOME_PID_ENV,
      'GROK_API_KEY', 'XAI_API_KEY', 'OPENROUTER_API_KEY'];
    const saved = names.map(n => process.env[n]);
    const realFetch = globalThis.fetch;
    let hosts: string[] = [];
    globalThis.fetch = (async (url: unknown) => {
      hosts.push(new URL(url instanceof Request ? url.url : String(url)).host);
      return new Response('{"error":{"message":"synthetic stop"}}', { status: 400 });
    }) as unknown as typeof fetch;
    const send = async (provider: LLMProvider) => {
      hosts = [];
      let error = '';
      try { for await (const _ of provider.streamChat!([{ role: 'user', content: 'ping' }])) { /* drain */ } } catch (e) { error = String(e); }
      return { hosts: [...new Set(hosts)], error };
    };
    try {
      for (const n of names) delete process.env[n];
      process.env.ELANOUS_KEY_CACHE_DIR = dir;
      process.env[TEST_USER_HOME_ENV] = home; // no login of this machine takes part
      process.env[TEST_USER_HOME_PID_ENV] = String(process.pid);
      process.env.CODEX_HOME = join(home, 'codex');
      for (const c of CASES) {
        const model = PROVIDERS[c.name]!.defaultModel;
        for (const key of [FOREIGN, c.own]) {
          process.env[c.slot] = key;
          _resetKeyCacheForTests();
          const configured = getProviderForConfig({ llm: { provider: c.name, model, apiKey: key } } as unknown as UserConfig, model);
          for (const [way, provider] of [['by name', PROVIDERS[c.name]!], ['config', configured]] as const) {
            const { hosts: sent, error } = await send(provider);
            ctx.recorder.event('key.issuer', { provider: c.name, way, foreign: key === FOREIGN, sent });
            if (key === FOREIGN) {
              if (provider.available() || sent.length || !error || error.includes(FOREIGN))
                return simWorldFailure(`${c.name} ${way}: ${sent.join()}`, 'A key from another company is offered or sent');
            } else if (!provider.available() || sent.join() !== c.host) return simWorldFailure(`${c.name} ${way}: ${sent.join()}`, 'The own key is no longer used');
          }
          // The real auto selection, with this key as the only credential. `openai` keys are left out of the model-less pick on purpose.
          for (const [way, pick] of [
            ['auto', () => getProvider()],
            ['config auto', () => getProviderForConfig({ llm: { provider: 'auto', model: '', fallbackChain: [] } } as unknown as UserConfig)],
          ] as const) {
            let picked: LLMProvider | undefined;
            try { picked = pick(); } catch { /* nothing usable */ }
            const sent = picked?.name === c.name ? (await send(picked)).hosts : [];
            ctx.recorder.event('key.issuer', { provider: c.name, way, foreign: key === FOREIGN, picked: picked?.name ?? null, sent });
            if (key === FOREIGN ? picked?.name === c.name || sent.length : way === 'auto' && c.name === 'openai' ? false : picked?.name !== c.name || sent.join() !== c.host)
              return simWorldFailure(`${c.name} ${way}: ${picked?.name ?? 'none'} ${sent.join()}`, key === FOREIGN ? 'Auto selection picked a provider whose key is another company’s' : 'Auto selection no longer uses the own key');
          }
        }
        delete process.env[c.slot];
      }
      return { ok: true };
    } finally {
      globalThis.fetch = realFetch;
      names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; });
      _resetKeyCacheForTests();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
