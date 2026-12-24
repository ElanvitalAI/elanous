// GENJOB-DESIGN-PROVIDER — the real brain choice, no brain handed in: a paid key is refused before anything is sent or ordered,
// and the person reads why. Every outgoing request is caught here; nothing leaves the scene. A real subscription login is not
// measured here: which login a machine can use depends on that machine.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDesignGenRegistry } from '../../../graph-runner/capability-providers/design-gen-registry.js';
import { dispatchGraphContract } from '../../../graph-runner/capabilities.js';
import { decideProviderForConfig } from '../../../llm.js';
import { llmConfigFor } from '../../../llm/provider-credentials.js';
import { liveRoleLlmDeps } from '../../../loop-agent/role-llm.js';
import { lookupLlmTierSpec } from '../../../model-tier/llm-tier-map.js';
import { getUserConfig, runWithUserConfigSnapshot, type UserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REFUSED = 'DESIGN_NEEDS_SUBSCRIPTION: Connect a subscription brain to generate designs.';
const paid = (['anthropic', 'openai', 'openrouter', 'gemini'] as const).map(provider => [provider, lookupLlmTierSpec(provider, 'balanced').model] as const);
const KEY_ENV = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GENJOB-DESIGN-PAID-KEY-REFUSED', title: 'A paid key is refused before a design is ordered',
  async run(ctx) {
    const root = join(ctx.universeRoot, `design-brain-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const env = { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: undefined, ELANOUS_LLM_MODE: 'real', ELANOUS_ROLE_LLM_PLANNING: undefined,
      ...Object.fromEntries(KEY_ENV.map(name => [name, 'sim-paid-key'])) } as Record<string, string | undefined>;
    const before = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
    const put = (values: Record<string, string | undefined>) => { for (const [name, value] of Object.entries(values)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } };
    const configDir = getElanousConfigDirOverride();
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    try {
      put(env);
      setElanousConfigDir(root, 'programmatic');
      globalThis.fetch = Object.assign(async (input: string | URL | Request) => {
        sent.push(new URL(input instanceof Request ? input.url : String(input)).host);
        return new Response('{"error":{"message":"caught by the scene"}}', { status: 400 });
      }, { preconnect: () => {} }) as typeof fetch;
      const base = getUserConfig();
      const order = async (provider: string, model: string) => {
        const config = { ...base, llm: { ...base.llm, provider, model, apiKey: 'sim-paid-key' },
          roleLlm: { planning: { provider, model } } } as unknown as UserConfig;
        return runWithUserConfigSnapshot(config, async () => {
          const chosen = liveRoleLlmDeps().resolve('planning');
          const auth = decideProviderForConfig({ ...config, llm: llmConfigFor(config.llm, provider as never, model) }, model).auth;
          const home = join(root, provider);
          const from = sent.length;
          // Neither a brain nor a device is handed in: this is what a graph run gets.
          const result = await dispatchGraphContract('generation.design@1',
            { graphId: ctx.engine, runId: String(ctx.seed), nodeId: provider, outputs: {}, input: { kind: 'screen', ask: 'A shop' } }, createDesignGenRegistry({ root: home }));
          return { provider: chosen?.provider, auth, live: !!liveRoleLlmDeps().provider(provider, model), ok: result.ok, error: result.ok ? '' : String(result.error),
            sent: sent.slice(from), ordered: existsSync(join(home, '.elanous', 'design', 'jobs')) };
        });
      };
      const refused = [];
      for (const [provider, model] of paid) refused.push(await order(provider, model));
      ctx.recorder.event('design.brain', { refused });
      const bad = refused.filter((row, index) => row.provider !== paid[index]![0] || row.auth !== 'apikey' || !row.live || row.ok || !row.error.includes(REFUSED) || row.sent.length || row.ordered);
      if (bad.length) return simWorldFailure('paid-key-reached', JSON.stringify(bad));
      return { ok: true };
    } finally {
      globalThis.fetch = realFetch;
      put(before);
      if (configDir) setElanousConfigDir(configDir, 'programmatic'); else resetElanousConfigDir();
    }
  },
}];
