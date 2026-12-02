// Brave web-search provider (SEARCH-PROVIDER-TOPIC-BENCH-ROUTING).
//
// Reads the typed secret slot `cred:brave.api_key` first, then falls back to the read-only
// BRAVE_API_KEY env var. Never logs, returns or embeds the credential in error text.
import { getSecretAsync, selectBackendFromConfig } from '../nexus/config/secrets/index.js';
import { readSearchJson, runSearchWithDeadline } from '../graph-runner/capability-providers/search-web-deadline.js';
import type { WebSearchHit, WebSearchProvider, WebSearchQuery, WebSearchResult } from './provider.js';

const BRAVE_WEB_API = 'https://api.search.brave.com/res/v1/web/search';
const BRAVE_SLOT = 'cred:brave.api_key';

export interface BraveWebSearchDeps {
  keyLookup?: (slot: string) => Promise<string | undefined>;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  getEnv?: (name: string) => string | undefined;
}

function resolveEnvBraveKey(deps: BraveWebSearchDeps): string {
  const raw = deps.getEnv ? deps.getEnv('BRAVE_API_KEY') : process.env.BRAVE_API_KEY;
  return raw?.trim() ?? '';
}

function safeHostname(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

function parsePublishedAt(row: Record<string, unknown>): number | undefined {
  for (const field of ['page_age', 'published_at', 'age']) {
    const raw = row[field];
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Date.parse(raw);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return undefined;
}

export function buildBraveWebSearchProvider(deps: BraveWebSearchDeps = {}): WebSearchProvider {
  const lookup = deps.keyLookup ?? (async (slot: string) => { selectBackendFromConfig(); return getSecretAsync(slot); });
  const keyForRequest = async (): Promise<string> => {
    let stored: string | undefined;
    try { stored = await lookup(BRAVE_SLOT); }
    catch { throw new Error('Brave credential unavailable'); }
    return stored === undefined ? resolveEnvBraveKey(deps) : stored.trim();
  };
  return {
    id: 'brave',
    displayName: 'Brave Search',
    available: () => resolveEnvBraveKey(deps).length > 0,
    availableAsync: signal => runSearchWithDeadline(async scope => {
      scope.throwIfAborted();
      const key = await keyForRequest();
      scope.throwIfAborted();
      return key.length > 0;
    }, signal),
    async search(q: WebSearchQuery, signal?: AbortSignal): Promise<WebSearchResult> {
      const started = Date.now();
      return runSearchWithDeadline(async scope => {
        scope.throwIfAborted();
        const key = await keyForRequest();
        scope.throwIfAborted();
        if (!key) throw new Error('Brave API key not configured');
        // 출처: https://api-dashboard.search.brave.com/api-reference/web/search/get — count 1..20.
        const limit = Math.max(1, Math.min(q.limit ?? 5, 20));
        const url = new URL(BRAVE_WEB_API);
        url.searchParams.set('q', q.query);
        url.searchParams.set('count', String(limit));
        url.searchParams.set('result_filter', 'web');
        const resp = await (deps.fetch ?? fetch)(url, {
          method: 'GET',
          headers: { accept: 'application/json', 'x-subscription-token': key },
          signal: scope,
          redirect: 'error',
        });
        if (!resp.ok) throw new Error(`Brave search HTTP ${resp.status}`);
        // 출처: src/graph-runner/capability-providers/brave-search.ts — 1 MB response cap.
        const json = await readSearchJson(resp, scope, 1_000_000) as {
          web?: { results?: Array<Record<string, unknown>> };
        };
        const rows = Array.isArray(json.web?.results) ? json.web.results : [];
        let hits: WebSearchHit[] = rows.map(row => {
          const publishedAt = parsePublishedAt(row);
          const snippet = typeof row.description === 'string' ? row.description.replace(/<[^>]*>/g, '') : '';
          return {
            url: String(row.url ?? ''),
            title: String(row.title ?? row.url ?? '(untitled)'),
            snippet,
            ...(publishedAt !== undefined ? { publishedAt } : {}),
            metadata: row,
          };
        }).filter(hit => hit.url.length > 0);
        if (q.allowDomains && q.allowDomains.length > 0) {
          const allow = q.allowDomains.map(domain => domain.toLowerCase());
          hits = hits.filter(hit => allow.some(domain => safeHostname(hit.url).endsWith(domain)));
        }
        if (q.blockDomains && q.blockDomains.length > 0) {
          const block = q.blockDomains.map(domain => domain.toLowerCase());
          hits = hits.filter(hit => !block.some(domain => safeHostname(hit.url).endsWith(domain)));
        }
        return { hits, providerName: 'brave', durationMs: Date.now() - started };
      }, signal);
    },
  };
}
