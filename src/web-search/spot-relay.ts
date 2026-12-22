import { brainTokenPath } from '../kit/compute-grant/worker-local.js';
import { readSearchJson } from '../graph-runner/capability-providers/search-web-deadline.js';
import { readFileSync } from 'node:fs';
import { loadGrantPolicy } from '../kit/compute-grant/policy.js';
import type { WebSearchProvider, WebSearchResult } from './provider.js';

/** The gateway job already supplies this endpoint and a lease-scoped token. */
export function spotSearchUrl(): string | undefined {
  const raw = process.env.ELANOUS_BRAIN_RELAY_URL;
  if (!raw || !raw.endsWith('/v1/spot/brain')) return undefined;
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('Invalid spot search gateway');
  url.pathname = '/v1/spot/search';
  return url.href;
}

export const spotSearchTransport = {
  token: () => readFileSync(brainTokenPath(), 'utf8').trim(),
  send: (request: Request) => fetch(request),
};

/** No local-provider fallback: loss of the gateway is a capability failure. */
export async function probeSpotSearch(url: string, signal?: AbortSignal, timeoutMs?: number) {
  const policy = loadGrantPolicy().spotBrain;
  if (!policy) throw new Error('Spot search is disabled');
  const call = async <T>(body: object, scope?: AbortSignal): Promise<T> => {
    scope?.throwIfAborted();
    const token = spotSearchTransport.token();
    if (!/^ebt_[a-f0-9]{64}$/.test(token)) throw new Error('Missing spot job token');
    const bound = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs ?? policy.timeoutMs, policy.timeoutMs)));
    const requestSignal = scope ? AbortSignal.any([scope, bound]) : bound;
    const response = await spotSearchTransport.send(new Request(url, {
      method: 'POST', redirect: 'error', signal: requestSignal,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    if (!response.ok) throw new Error(`Spot search unavailable (${response.status}); retry after capability recovery`);
    return await readSearchJson(response, requestSignal, policy.maxBytes) as T;
  };
  const snapshot = await call<{ providers: { id: string; displayName: string }[] }>({ op: 'probe' }, signal);
  const providers: WebSearchProvider[] = snapshot.providers.map(p => ({
    ...p, available: () => true,
    search: (query, scope) => call<WebSearchResult>({ op: 'search', provider: p.id, query }, scope),
  }));
  return { providers, allProviders: providers,
    availability: providers.map(p => ({ provider: p.id, available: true })) };
}
