import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { loadPlaceBookPolicy } from '../../places/place-book.js';
import { placesNear, type NamedPlace, type NearbyResult } from '../../places/places-near.js';
import type { PlaceBookManifest, PlaceBookShop } from '../../../scripts/places/make-place-book.js';

import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { searchWeb, WebSearchUnavailableError } from '../../web-search/index.js';
import { ToolSafetyError, type DaemonToolDispatchCtx } from './types.js';
import { DEFAULT_LIMIT, MAX_LIMIT } from './web-search.js';

export interface DaemonPlacesNearArgs {
  query: string;
  near?: string;
  limit?: number;
  place?: string;
  kind?: string;
  distanceMeters?: number;
  address?: string;
}

export interface DaemonPlacesNearResult {
  query: string;
  near?: string;
  providerName: string;
  places: Array<{
    name: string;
    url: string;
    snippet?: string;
  }>;
  numPlaces: number;
}

export function buildPlacesNearTool(): LLMToolSpec {
  return {
    name: 'PlacesNear',
    description:
      'Find nearby places by web query, or use the local place book by supplying place, kind and distanceMeters (also supply query). Local results include source and date; ask about ambiguous places and disclose missing hours, prices and reviews. A missing local book is not an empty result.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Place category or name to look for.' },
        place: { type: 'string', description: 'Local place-book anchor name.' },
        kind: { type: 'string', description: 'Exact local place-book category.' },
        distanceMeters: { type: 'number', description: 'Local search radius in meters.' },
        address: { type: 'string', description: 'Anchor address selected to resolve ambiguity.' },
        near: { type: 'string', description: 'Area, address, or coordinates to search near.' },
        limit: { type: 'number', description: `Max places to return (default ${DEFAULT_LIMIT}, cap ${MAX_LIMIT}).` },
      },
      required: ['query'],
    },
  };
}

type LocalPlacesNearResult = NearbyResult | { status: 'invalid' | 'unavailable'; message: string };

export async function dispatchPlacesNear(
  args: DaemonPlacesNearArgs,
  ctx: DaemonToolDispatchCtx,
  search: typeof searchWeb = searchWeb,
): Promise<DaemonPlacesNearResult | LocalPlacesNearResult> {
  if ('place' in args || 'kind' in args || 'distanceMeters' in args || 'address' in args) {
    return dispatchLocalPlacesNear(args as unknown as Record<string, unknown>);
  }
  const query = String(args.query ?? '').trim();
  if (query.length === 0) {
    throw new ToolSafetyError('path-traversal', 'query is required');
  }
  const near = typeof args.near === 'string' && args.near.trim().length > 0
    ? args.near.trim()
    : undefined;
  const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
    ? Math.max(1, Math.min(Math.trunc(args.limit), MAX_LIMIT))
    : DEFAULT_LIMIT;
  const effectiveQuery = near ? `${query} near ${near}` : query;

  try {
    const result = await search(
      { query: effectiveQuery, limit },
      { signal: ctx.signal },
    );
    return {
      query,
      ...(near ? { near } : {}),
      providerName: result.providerName,
      places: result.hits.map((hit) => ({
        name: hit.title,
        url: hit.url,
        snippet: hit.snippet,
      })),
      numPlaces: result.hits.length,
    };
  } catch (err) {
    if (err instanceof WebSearchUnavailableError) {
      throw new ToolSafetyError('unavailable', err.message);
    }
    throw err;
  }
}

/** Read only local files; reject incomplete/corrupt books instead of claiming no shops exist. */
function dispatchLocalPlacesNear(args: Record<string, unknown>): LocalPlacesNearResult {
  if (typeof args.place !== 'string' || typeof args.kind !== 'string' || typeof args.distanceMeters !== 'number' || (args.address !== undefined && typeof args.address !== 'string')) {
    return { status: 'invalid', message: 'A place, kind and positive distance are required.' };
  }
  if (!args.place.trim() || !args.kind.trim() || !Number.isFinite(args.distanceMeters) || args.distanceMeters <= 0) return { status: 'invalid', message: 'A place, kind and positive distance are required.' };
  try {
    const root = join(getElanousConfigDir(), 'place-book');
    const policy = loadPlaceBookPolicy();
    const manifest = JSON.parse(readFileSync(join(root, policy.dataset.manifestFile), 'utf8')) as PlaceBookManifest;
    if (manifest.version !== 1 || typeof manifest.date !== 'string' || !manifest.date || manifest.datasetId !== policy.dataset.id || !Array.isArray(manifest.districts) || manifest.districts.length !== manifest.districtCount) throw new Error('bad manifest');
    const anchors = JSON.parse(readFileSync(join(root, 'named-places.json'), 'utf8')) as NamedPlace[];
    if (!Array.isArray(anchors) || !anchors.every(p => p && typeof p.name === 'string' && typeof p.address === 'string' && typeof p.lat === 'number' && typeof p.lon === 'number')) throw new Error('bad anchors');
    const shops: PlaceBookShop[] = [];
    for (const entry of manifest.districts) {
      if (typeof entry.file !== 'string' || entry.file.includes('/') || entry.file.includes('\\') || entry.file.includes('..')) throw new Error('bad filename');
      const bytes = readFileSync(join(root, 'districts', entry.file));
      if (bytes.length !== entry.size || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('bad checksum');
      const district = JSON.parse(gunzipSync(bytes).toString('utf8'));
      if (district.code !== entry.code || !Array.isArray(district.shops) || !district.shops.every((s: PlaceBookShop) => s && typeof s.name === 'string' && typeof s.branch === 'string' && typeof s.category === 'string' && typeof s.roadAddress === 'string' && typeof s.lat === 'number' && typeof s.lon === 'number')) throw new Error('bad district');
      shops.push(...district.shops);
    }
    const places = args.address === undefined ? anchors : anchors.filter(p => p.address === args.address);
    return placesNear({ source: policy.dataset.name, date: manifest.date, places, shops }, { place: args.place, kind: args.kind, distanceMeters: args.distanceMeters });
  } catch {
    return { status: 'unavailable', message: 'The complete local place book or named-place index is unavailable or invalid.' };
  }
}
