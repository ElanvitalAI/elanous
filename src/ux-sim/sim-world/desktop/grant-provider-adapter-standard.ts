import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { COMPUTE_GRANT_POLICY_PATH, loadGrantPolicy, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { PROVIDER_VERBS, adapterRequest, type ProviderKind } from '../../../kit/compute-grant/providers.js';
import type { SimWorldScenario } from '../types.js';

const KINDS: readonly ProviderKind[] = ['llm', 'media', 'gpu', 'saas'];

export const simWorldScenarios = [{
  id: 'GRANT-PROVIDER-ADAPTER-STANDARD',
  title: 'A grant provider is one YAML adapter with four verbs; OpenRouter and RunPod load through it',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };

    const raw = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')) as Record<string, unknown>;
    const policy = loadGrantPolicy();
    const adapters = policy.providerAdapters ?? {};
    const declared = raw.provider_adapters as Record<string, Record<string, { method: string; path: string }>>;
    for (const id of ['openrouter', 'runpod']) {
      const adapter = adapters[id];
      check(`${id} loads as an adapter with all four verbs`, !!adapter
        && PROVIDER_VERBS.every((verb) => adapter[verb].method === declared[id][verb].method && adapter[verb].path === declared[id][verb].path));
    }
    check('openrouter key grants keep their policy entry', policy.llmKeys.openrouter?.apiBase === (raw.llm_keys as Record<string, { api_base: string }>).openrouter.api_base);
    const runpodJobs = Object.entries(raw.jobs as Record<string, { provider: string }>).filter(([, job]) => job.provider === 'runpod').map(([id]) => id);
    check('runpod jobs keep their policy entries', runpodJobs.length > 0 && runpodJobs.every((id) => policy.jobs[id]?.provider === 'runpod'));

    const synthetic = parseGrantPolicy({
      ...raw,
      provider_adapters: {
        ...declared,
        ...Object.fromEntries(KINDS.map((kind) => [`synthetic-${kind}`, {
          kind,
          base: `https://${kind}.synthetic.test/v1`,
          issue: { method: 'POST', path: '/grants' },
          relay: { method: 'POST', path: '/grants/{grant}/call' },
          limit: { method: 'PATCH', path: '/grants/{grant}' },
          revoke: { method: 'DELETE', path: '/grants/{grant}' },
        }])),
      },
    });
    for (const kind of KINDS) {
      const adapter = synthetic.providerAdapters?.[`synthetic-${kind}`];
      const calls = adapter ? PROVIDER_VERBS.map((verb) => adapterRequest(adapter, verb, { grant: `g-${ctx.seed}` })) : [];
      ctx.recorder.event('desktop.grant', { kind, calls });
      check(`a synthetic ${kind} grant runs all four verbs from YAML alone`, adapter?.kind === kind && calls.length === 4
        && calls[0].url === `https://${kind}.synthetic.test/v1/grants`
        && calls.slice(1).every((call) => call.url.startsWith(`https://${kind}.synthetic.test/v1/grants/g-${ctx.seed}`)));
    }
    check('openrouter and runpod are unchanged beside the new providers',
      ['openrouter', 'runpod'].every((id) => JSON.stringify(synthetic.providerAdapters?.[id]) === JSON.stringify(adapters[id])));

    for (const verb of PROVIDER_VERBS) {
      const broken: Record<string, unknown> = { ...declared.openrouter };
      delete broken[verb];
      let refusal = '';
      try { parseGrantPolicy({ ...raw, provider_adapters: { broken } }); } catch (error) { refusal = (error as Error).message; }
      check(`an adapter missing ${verb} is refused at load naming ${verb}`, refusal === `provider adapter missing ${verb}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
