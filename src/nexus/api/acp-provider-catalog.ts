import { createLiveProviderCatalog } from '../../acp/provider-catalog-live.js';
import { debug } from '../../debug/log.js';
import { corsPreflight, jsonResponse } from './json-response.js';

export async function handleAcpProviderCatalog(
  req: Request,
  authorizeOwner: (req: Request) => boolean,
  catalog: ReturnType<typeof createLiveProviderCatalog> = createLiveProviderCatalog(),
): Promise<Response> {
  if (req.method === 'OPTIONS') return corsPreflight('GET, POST, OPTIONS');
  if (req.method !== 'GET' && req.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
  if (!authorizeOwner(req)) return jsonResponse({ error: 'Unauthorized.' }, 401);

  if (req.method === 'GET') return jsonResponse(await catalog.list());
  const body = await req.json().catch(() => null);
  if (typeof body?.id !== 'string') return jsonResponse({ error: 'A provider ID is required.' }, 400);
  try {
    await catalog.add(body.id);
    debug.log('acp.catalog', 'provider-added', { id: body.id });
    return jsonResponse({ ok: true });
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : 'Provider could not be added.' }, 400);
  }
}
