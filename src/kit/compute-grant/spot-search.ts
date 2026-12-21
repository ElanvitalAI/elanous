import type { WebSearchProvider, WebSearchQuery } from '../../web-search/provider.js';

/** Runs only on the relay; the worker receives provider descriptions and search results. */
export async function spotSearch(body: Record<string, unknown>, signal: AbortSignal,
  providers?: (signal: AbortSignal) => Promise<WebSearchProvider[]>) {
  if (!providers) {
    const { spotSearchUrl } = await import('../../web-search/spot-relay.js');
    if (spotSearchUrl()) throw new Error('Search relay cannot forward to itself');
    providers = (await import('../../web-search/index.js')).getAvailableResearchWebSearchProvidersAsync;
  }
  const ready = await providers(signal);
  signal.throwIfAborted();
  if (body.op === 'probe') return { providers: ready.map(({ id, displayName }) => ({ id, displayName })) };
  const q = body.query as WebSearchQuery | undefined;
  if (body.op !== 'search' || !q || typeof q.query !== 'string' || !q.query.trim()
    || (q.limit !== undefined && (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 20))
    || [q.allowDomains, q.blockDomains].some(v => v !== undefined && (!Array.isArray(v) || v.some(d => typeof d !== 'string')))
    || (q.recencyDays !== undefined && (!Number.isFinite(q.recencyDays) || q.recencyDays < 0)))
    throw new Error('Invalid search request');
  const provider = ready.find(p => p.id === body.provider);
  if (!provider) throw new Error('Search provider unavailable');
  const result = await provider.search({ query: q.query, limit: q.limit, allowDomains: q.allowDomains,
    blockDomains: q.blockDomains, recencyDays: q.recencyDays }, signal);
  signal.throwIfAborted();
  return { providerName: result.providerName, durationMs: result.durationMs, note: result.note, xSearch: result.xSearch,
    hits: result.hits.map(({ url, title, snippet, score, publishedAt, xSearchSource }) =>
      ({ url, title, snippet, score, publishedAt, xSearchSource })) };
}
