import { expect, test } from 'bun:test';
import { PROVIDER_VERBS, adapterRequest, loadProviderAdapter, type ProviderKind } from './providers.js';
import { loadGrantPolicy, parseGrantPolicy } from './policy.js';

const op = { method: 'POST', path: '/operation' };
const full = (kind: string) => ({ kind, base: 'https://example.test', issue: op, relay: op, limit: op, revoke: op });

test('the adapter standard is exactly four verbs', () => {
  expect([...PROVIDER_VERBS]).toEqual(['issue', 'relay', 'limit', 'revoke']);
});

test('refuses to load an adapter missing a verb and names the missing verb', () => {
  for (const verb of PROVIDER_VERBS) {
    const raw: Record<string, unknown> = full('llm');
    delete raw[verb];
    expect(() => loadProviderAdapter(raw)).toThrow(`provider adapter missing ${verb}`);
  }
});

test('a YAML adapter of each kind loads through the policy with all four verbs', () => {
  const kinds: ProviderKind[] = ['llm', 'media', 'gpu', 'saas'];
  const policy = parseGrantPolicy({ provider_adapters: Object.fromEntries(kinds.map((k) => [`p-${k}`, full(k)])) });
  for (const k of kinds) {
    const a = policy.providerAdapters?.[`p-${k}`];
    expect(a?.kind).toBe(k);
    for (const verb of PROVIDER_VERBS) expect(a?.[verb]).toEqual(op);
  }
});

test('a policy adapter missing a verb is refused at load with the verb named', () => {
  const { limit: _limit, ...noLimit } = full('gpu');
  expect(() => parseGrantPolicy({ provider_adapters: { broken: noLimit } })).toThrow('provider adapter missing limit');
});

test('the packaged policy declares OpenRouter and RunPod as four-verb adapters', () => {
  const adapters = loadGrantPolicy().providerAdapters ?? {};
  expect(adapters.openrouter?.kind).toBe('llm');
  expect(adapters.runpod?.kind).toBe('gpu');
  for (const verb of PROVIDER_VERBS) {
    expect(adapters.openrouter?.[verb].path.startsWith('/')).toBe(true);
    expect(adapters.runpod?.[verb].path.startsWith('/')).toBe(true);
  }
});

test('a verb request fills its path parameters and refuses a missing one by name', () => {
  const adapter = loadProviderAdapter({ ...full('saas'), revoke: { method: 'DELETE', path: '/grants/{grant}' } });
  expect(adapterRequest(adapter, 'issue')).toEqual({ method: 'POST', url: 'https://example.test/operation' });
  expect(adapterRequest(adapter, 'revoke', { grant: 'a b' })).toEqual({ method: 'DELETE', url: 'https://example.test/grants/a%20b' });
  expect(() => adapterRequest(adapter, 'revoke')).toThrow('provider adapter revoke needs grant');
});
