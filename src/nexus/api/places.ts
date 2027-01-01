import { join } from 'node:path';
import { lookupPlace, PlaceBookError } from '../../places/place-book.js';

const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });

export interface PlacesLookupOpts {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

/** Owner-authenticated HTTP handler for `/v1/places/lookup`. */
export async function handlePlacesLookup(req: Request, configDir: string, opts: PlacesLookupOpts = {}): Promise<Response> {
  if (req.method !== 'POST') return reply({ error: 'method-not-allowed' }, 405);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return reply({ error: 'invalid' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'invalid' }, 400);
  const data = body as Record<string, unknown>;
  const address = typeof data.address === 'string' ? data.address : '';
  const name = typeof data.name === 'string' ? data.name : undefined;
  const districtCode = typeof data.districtCode === 'string' ? data.districtCode : undefined;
  const baseUrl = typeof data.baseUrl === 'string' ? data.baseUrl : opts.baseUrl;
  const refreshManifest = data.refreshManifest === true;
  const forceFetch = data.forceFetch === true;

  try {
    const result = await lookupPlace({
      name,
      address,
      districtCode,
      cacheDir: join(configDir, 'place-book'),
      baseUrl,
      refreshManifest,
      forceFetch,
      fetchImpl: opts.fetchImpl,
    });
    return reply({ ok: true, ...result });
  } catch (err) {
    if (err instanceof PlaceBookError) {
      const status =
        err.code === 'invalid-query' ? 400
          : err.code === 'district-not-found' ? 404
            : err.code === 'checksum-mismatch' || err.code === 'size-mismatch' || err.code === 'invalid-district-file' ? 422
              : 503;
      return reply({ error: err.code, message: err.message }, status);
    }
    return reply({ error: 'place-book-unavailable' }, 503);
  }
}
