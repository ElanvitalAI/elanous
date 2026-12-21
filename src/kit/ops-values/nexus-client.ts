import { localNexusBaseUrl, readLocalNexusToken } from '../../nexus/local-endpoint.js';
import type { showRows, syncSnapshot, WriteIn, WriteOut } from './door.js';
import type { OpsEventRow } from './store.js';

export const valuesPath = '/v1/ops/values';

export function opsClient(base = localNexusBaseUrl(), token = readLocalNexusToken(), send: (url: string, init: RequestInit) => Promise<Response> = fetch) {
  async function request<T>(method: string, data?: unknown, query = '', offline?: () => Promise<T>): Promise<T> {
    let response: Response;
    try {
      if (!base) throw Error('No Nexus runtime');
      response = await send(base + valuesPath + query, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
        body: JSON.stringify(data),
      });
    } catch {
      if (offline) return offline();
      throw Error('Nexus unavailable. Check history before retrying. Offline writes are disabled.');
    }
    if (response.status === 503 && offline) return offline();
    const result = await response.json() as T & { error?: string; ok?: boolean };
    if (!response.ok && result.ok !== false) throw Error(result.error ?? response.statusText);
    return result;
  }
  return {
    setOpsValue: (input: WriteIn) => request<WriteOut>('PUT', input),
    unsetOpsValue: (key: string, by: string, why: string, ref?: string | null) => request<WriteOut>('DELETE', { key, by, why, ref }),
    syncSnapshot: () => request<ReturnType<typeof syncSnapshot>>('POST', { sync: true }),
    showRows: (fallback?: () => Promise<ReturnType<typeof showRows>>) => request<ReturnType<typeof showRows>>('GET', undefined, '', fallback),
    scratch: () => request<ReturnType<typeof import('./reader.js').pregateScratchPolicy>>('GET', undefined, '?scratch',
      async () => (await import('./reader.js')).pregateScratchPolicy(undefined, true)),
    history: (key: string | undefined, limit: number) => request<OpsEventRow[]>('GET', undefined,
      '?' + new URLSearchParams({ history: key ?? '', limit: String(limit) }),
      async () => (await import('./door.js')).readHistory(key, limit)),
  };
}
