// LLM-KEY-ISSUER-CHECK-ALL-PROVIDERS — a key saved in the wrong company's slot is never sent, whichever way the provider was picked.
// Review of #50270: the check covered providers built from the config; the ones picked by name or by auto selection sent the key.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _resetKeyCacheForTests } from '../../../config.js';
import { TEST_USER_HOME_ENV, TEST_USER_HOME_PID_ENV } from '../../../instance/resolve.js';
import { getProvider, getProviderForConfig, PROVIDERS, type LLMProvider } from '../../../llm.js';
import { tierModel } from '../../../llm/model-defaults.js';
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
      const yielded: string[] = [];
      try {
        for await (const chunk of provider.streamChat!([{ role: 'user', content: 'ping' }])) {
          yielded.push(typeof chunk === 'string' ? chunk : JSON.stringify(chunk));
        }
      } catch (e) { error = String(e); }
      return { hosts: [...new Set(hosts)], error, yielded: yielded.join('\n') };
    };
    try {
      for (const n of names) delete process.env[n];
      process.env.ELANOUS_LLM_MODE = 'real';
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
          for (const [way, provider] of [['by name', PROVIDERS[c.name]!], ['by model', getProvider(model)], ['config', configured]] as const) {
            const { hosts: sent, error, yielded } = await send(provider);
            ctx.recorder.event('key.issuer', { provider: c.name, way, foreign: key === FOREIGN, sent });
            if (key === FOREIGN) {
              if (yielded.includes(FOREIGN))
                return simWorldFailure(`${c.name} ${way}: expected yielded response without foreign key, observed ${yielded}`, 'Yielded response exposed a key from another company');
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
            const sentResult = picked?.name === c.name ? await send(picked) : undefined;
            const sent = sentResult?.hosts ?? [];
            ctx.recorder.event('key.issuer', { provider: c.name, way, foreign: key === FOREIGN, picked: picked?.name ?? null, sent });
            if (key === FOREIGN && sentResult?.yielded.includes(FOREIGN))
              return simWorldFailure(`${c.name} ${way}: expected yielded response without foreign key, observed ${sentResult.yielded}`, 'Yielded response exposed a key from another company');
            if (key === FOREIGN ? picked?.name === c.name || sent.length : way === 'auto' && c.name === 'openai' ? false : picked?.name !== c.name || sent.join() !== c.host)
              return simWorldFailure(`${c.name} ${way}: ${picked?.name ?? 'none'} ${sent.join()}`, key === FOREIGN ? 'Auto selection picked a provider whose key is another company’s' : 'Auto selection no longer uses the own key');
          }
        }
        delete process.env[c.slot];
        // Exercise the shipped model selector and both auto selectors with
        // independently supplied foreign formats, without changing the cases above.
        const extraCases = [
          { name: 'openai', slot: 'OPENAI_API_KEY', model: tierModel('balanced', 'openai'), keys: ['sk-ant-other', 'AIza-other', 'xai-other', 'sk-or-other'] },
          { name: 'anthropic', slot: 'ANTHROPIC_API_KEY', model: tierModel('balanced', 'anthropic'), keys: ['sk-proj-other', 'AIza-other', 'xai-other', 'sk-or-other'] },
          { name: 'gemini', slot: 'GEMINI_API_KEY', model: tierModel('balanced', 'gemini'), keys: ['sk-proj-other', 'sk-ant-other', 'xai-other', 'sk-or-other'] },
        ] as const;
        const extra = extraCases.find(x => x.name === c.name)!;
        const savedSlot = process.env[extra.slot];
        const savedMode: string | undefined = process.env.ELANOUS_LLM_MODE;
        const savedRemote = process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
        try {
          process.env.ELANOUS_LLM_MODE = 'real';
          delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
          for (const key of extra.keys) {
            process.env[extra.slot] = key;
            _resetKeyCacheForTests();

            hosts = [];
            let named: LLMProvider | undefined;
            let namedError = '';
            let namedOutput = '';
            try {
              named = getProvider(extra.model);
              for await (const event of named.streamChat!([{ role: 'user', content: 'ping' }])) {
                namedOutput += JSON.stringify(event);
              }
            } catch (e) { namedError = String(e); }
            const namedAvailable = named?.available();
            const namedLeaked = namedError.includes(key) || namedOutput.includes(key);
            if (named?.name !== extra.name || namedAvailable !== false || hosts.length !== 0 || !namedError || namedLeaked) {
              return simWorldFailure(
                `${extra.name} getProvider(model): expected selected provider unavailable, refusal, 0 requests and no key; observed provider=${named?.name ?? 'none'}, available=${namedAvailable}, error=${!!namedError}, requests=${hosts.length}, key disclosed=${namedLeaked}`,
                'Named provider did not safely reject a foreign key',
              );
            }

            for (const [way, pick] of [
              ['auto', () => getProvider()],
              ['config auto', () => getProviderForConfig({ llm: { provider: 'auto', model: '', fallbackChain: [] } } as unknown as UserConfig)],
            ] as const) {
              hosts = [];
              let picked: LLMProvider | undefined;
              let error = '';
              try { picked = pick(); } catch (e) { error = String(e); }
              const leaked = error.includes(key);
              if (picked?.name === extra.name || hosts.length !== 0 || leaked) {
                return simWorldFailure(
                  `${extra.name} ${way}: expected another provider or refusal, 0 requests and no key in error; observed provider=${picked?.name ?? 'none'}, requests=${hosts.length}, key disclosed=${leaked}`,
                  'Auto selection did not safely reject a foreign key',
                );
              }
              ctx.recorder.event('key.issuer.extra', { provider: extra.name, way, picked: picked?.name ?? null, requests: hosts.length, keyDisclosed: leaked });
            }
          }
        } finally {
          if (savedSlot === undefined) delete process.env[extra.slot]; else process.env[extra.slot] = savedSlot;
          if (savedMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = savedMode;
          if (savedRemote === undefined) delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY; else process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = savedRemote;
          _resetKeyCacheForTests();
        }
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
