// MAP-CARD-IN-THE-CHAT — pure parser, validator, and tile math (Web Mercator, 256-point pictures) for ```map blocks.
// No DOM, no fs, no network, no logging of coordinates, search terms, or place names.
import { isAlias, parse, parseDocument, visit } from 'yaml';
import policyPack from '../../graphs/policies/chat-map.yaml';

// Webpack supplies YAML text; Bun supplies the parsed object.
export function parseChatMapPolicy(input: unknown) {
  const value: unknown = typeof input === 'string' ? parse(input) : input;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid chat map policy');
  const p = value as Record<string, unknown>;
  const number = (key: string, min: number) => {
    const n = p[key];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min) throw new Error(`Invalid chat map policy: ${key}`);
    return n;
  };
  const text = (key: string) => {
    const s = p[key];
    if (typeof s !== 'string' || !s.trim()) throw new Error(`Invalid chat map policy: ${key}`);
    return s;
  };
  return {
    maxPlaces: number('max_places', 1),
    maxBytes: number('max_bytes', 1),
    singlePlaceZoom: number('single_place_zoom', 0),
    fitPaddingPx: number('fit_padding_px', 0),
    tileUrl: text('tile_url'),
    attribution: text('attribution'),
    attributionUrl: text('attribution_url'),
  };
}

const policy = parseChatMapPolicy(policyPack);
export const CHAT_MAP_MAX_PLACES = policy.maxPlaces;
export const CHAT_MAP_MAX_BYTES = policy.maxBytes;
export const CHAT_MAP_SINGLE_PLACE_ZOOM = policy.singlePlaceZoom;
export const CHAT_MAP_FIT_PADDING_PX = policy.fitPaddingPx;
export const CHAT_MAP_TILE_URL = policy.tileUrl;
export const CHAT_MAP_ATTRIBUTION = policy.attribution;
export const CHAT_MAP_ATTRIBUTION_URL = policy.attributionUrl;

export type ChatMapKind = 'places' | 'route' | 'area';

export interface ChatMapPlace {
  readonly index: number;
  readonly pinNumber: number | null;
  readonly name: string;
  readonly koreanName: string;
  readonly address: string;
  readonly source: string;
  readonly note: string;
  readonly lat: number | null;
  readonly lng: number | null;
}

export interface ChatMapData {
  readonly title: string;
  readonly kind: ChatMapKind;
  readonly places: readonly ChatMapPlace[];
  readonly totalPlaces: number;
  readonly overflowCount: number;
  readonly hasCoordinates: boolean;
}

export interface ChatMapFallbackPlace {
  readonly name: string;
  readonly address: string;
  readonly note: string;
}

export type ChatMapRead =
  | { readonly ok: true; readonly map: ChatMapData }
  | { readonly ok: false; readonly reason: string; readonly title: string; readonly fallbackPlaces: readonly ChatMapFallbackPlace[] };

export interface ChatMapTile {
  readonly key: string;
  readonly url: string;
  readonly left: number;
  readonly top: number;
}

export interface ChatMapPinPoint {
  readonly pinNumber: number;
  readonly name: string;
  readonly koreanName: string;
  readonly left: number;
  readonly top: number;
}

/** What one map of a given size shows: its pictures and its pins, in points from the top left corner. */
export interface ChatMapView {
  readonly zoom: number;
  readonly tiles: readonly ChatMapTile[];
  readonly pins: readonly ChatMapPinPoint[];
}

const VALID_KINDS = new Set<ChatMapKind>(['places', 'route', 'area']);
export const CHAT_MAP_TILE_PX = 256; // not-policy: the edge of one picture in the Web Mercator tile scheme
const MAX_LATITUDE = 85.05112878; // not-policy: where the square Web Mercator world ends

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asCoord(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value >= min && value <= max ? value : null;
}

/** Extract a plain list of places from broken or unreadable block text so it never shows a red error. */
export function extractFallbackPlaces(source: string): { title: string; fallbackPlaces: ChatMapFallbackPlace[] } {
  let title = '';
  // JSON has no lines to read places from; the card shows the block as it was written.
  if (source.trimStart().startsWith('{')) return { title, fallbackPlaces: [] };
  const fallbackPlaces: ChatMapFallbackPlace[] = [];
  let current: { name: string; address: string; note: string } | null = null;
  const pushCurrent = () => {
    if (current && (current.name || current.address || current.note)) {
      fallbackPlaces.push({
        name: current.name || current.address || current.note,
        address: current.name ? current.address : '',
        note: current.name ? current.note : '',
      });
    }
    current = null;
  };

  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || /^places\s*:/iu.test(line) || line === '---' || line === '```') continue;
    const titleMatch = /^title\s*:\s*(.+)$/iu.exec(line);
    if (titleMatch && !current && fallbackPlaces.length === 0) {
      title = titleMatch[1]!.replace(/^["']|["']$/gu, '').trim();
      continue;
    }
    if (/^(?:kind|style|zoom)\s*:/iu.test(line)) continue;
    const listItem = /^-\s*(.*)$/u.exec(line);
    if (listItem) {
      pushCurrent();
      const rest = listItem[1]!.trim();
      const nameInline = /^name\s*:\s*(.+)$/iu.exec(rest);
      if (nameInline) {
        current = { name: nameInline[1]!.replace(/^["']|["']$/gu, '').trim(), address: '', note: '' };
      } else {
        current = { name: rest.replace(/^["']|["']$/gu, '').trim(), address: '', note: '' };
      }
      continue;
    }
    const field = /^(name|address|note|reason)\s*:\s*(.+)$/iu.exec(line);
    if (field) {
      const key = field[1]!.toLowerCase();
      const val = field[2]!.replace(/^["']|["']$/gu, '').trim();
      if (!current) current = { name: '', address: '', note: '' };
      if (key === 'name') current.name = val;
      else if (key === 'address') current.address = val;
      else current.note = val;
      continue;
    }
    if (/^(?:lat|lng|lon|source)\s*:/iu.test(line)) continue;
    if (!current) {
      fallbackPlaces.push({ name: line, address: '', note: '' });
    }
  }
  pushCurrent();
  return { title, fallbackPlaces: fallbackPlaces.slice(0, CHAT_MAP_MAX_PLACES) };
}

/** Parse and validate a fenced ```map block. */
export function readMapBlock(text: string): ChatMapRead {
  const source = text.replace(/\n$/u, '');
  const fail = (reason: string): ChatMapRead => {
    const fb = extractFallbackPlaces(source);
    return { ok: false, reason, title: fb.title, fallbackPlaces: fb.fallbackPlaces };
  };
  if (!source.trim()) return fail('empty map block');
  if (new TextEncoder().encode(source).length > CHAT_MAP_MAX_BYTES) {
    return fail(`the description is over ${CHAT_MAP_MAX_BYTES.toLocaleString('en-US')} bytes`);
  }

  let parsed: unknown;
  try {
    const doc = parseDocument(source);
    if (doc.errors.length) return fail('the description is not valid YAML');
    let refused = '';
    visit(doc, {
      Node: (_key, node) => {
        refused = isAlias(node) ? 'YAML aliases are not allowed' : node.tag ? 'YAML tags are not allowed' : '';
        return refused ? visit.BREAK : undefined;
      },
    });
    if (refused) return fail(refused);
    parsed = doc.toJS();
  } catch {
    return fail('the description is not valid YAML');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail('map block must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  const rawKind = obj.kind === undefined ? 'places' : obj.kind;
  if (typeof rawKind !== 'string' || !VALID_KINDS.has(rawKind as ChatMapKind)) {
    return fail('invalid map kind');
  }
  // Answers of 12-30 were told {"locations":[…]} or one bare place; both are read as places.
  const rawPlaces = obj.places ?? obj.locations ?? (typeof obj.name === 'string' ? [obj] : undefined);
  if (!Array.isArray(rawPlaces) || rawPlaces.length === 0) {
    return fail('places must be a non-empty list');
  }

  const title = asTrimmedString(obj.title);
  const visibleRaw = rawPlaces.slice(0, CHAT_MAP_MAX_PLACES);
  const overflowCount = Math.max(0, rawPlaces.length - CHAT_MAP_MAX_PLACES);

  const places: ChatMapPlace[] = [];
  let nextPin = 1;
  for (let i = 0; i < visibleRaw.length; i += 1) {
    const item = visibleRaw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return fail('each place must be an object');
    }
    const rec = item as Record<string, unknown>;
    const name = asTrimmedString(rec.name);
    if (!name) return fail('each place needs a name');
    const koreanName = asTrimmedString(rec.koreanName ?? rec.name_ko ?? rec.ko);
    const address = asTrimmedString(rec.address);
    const sourceName = asTrimmedString(rec.source);
    const note = asTrimmedString(rec.note ?? rec.reason);
    const lat = asCoord(rec.lat, -MAX_LATITUDE, MAX_LATITUDE);
    const lng = asCoord(rec.lng ?? rec.lon, -180, 180);
    const hasBothCoords = lat !== null && lng !== null;
    // A pin stands only where a source gave the place and its point; the list carries the same numbers as the map.
    const pinNumber = sourceName && hasBothCoords ? nextPin++ : null;
    places.push({
      index: i,
      pinNumber,
      name,
      koreanName,
      address,
      source: sourceName,
      note,
      lat: hasBothCoords ? lat : null,
      lng: hasBothCoords ? lng : null,
    });
  }

  return {
    ok: true,
    map: {
      title,
      kind: rawKind as ChatMapKind,
      places,
      totalPlaces: rawPlaces.length,
      overflowCount,
      hasCoordinates: places.some((p) => p.lat !== null && p.lng !== null),
    },
  };
}

/** The map of the pinned places: all pins fit; one place stands at street level. Null when no place has a pin. */
export function computeMapView(places: readonly ChatMapPlace[], width: number, height: number, navigation?: { zoomDelta: number; x: number; y: number }): ChatMapView | null {
  const points = places.flatMap((p) => p.pinNumber === null || p.lat === null || p.lng === null ? [] : [{
    pinNumber: p.pinNumber,
    name: p.name,
    koreanName: p.koreanName,
    x: (p.lng + 180) / 360,
    y: (1 - Math.asinh(Math.tan((p.lat * Math.PI) / 180)) / Math.PI) / 2,
  }]);
  if (points.length === 0) return null;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const room = (span: number, size: number) =>
    span === 0 ? Infinity : Math.max(1, size - 2 * CHAT_MAP_FIT_PADDING_PX) / (span * CHAT_MAP_TILE_PX);
  const fits = Math.floor(Math.log2(Math.min(room(maxX - minX, width), room(maxY - minY, height))));
  const zoom = Math.max(0, Math.min(CHAT_MAP_SINGLE_PLACE_ZOOM, fits + (navigation?.zoomDelta ?? 0)));
  const across = 2 ** zoom, world = across * CHAT_MAP_TILE_PX;
  const left = Math.round(((minX + maxX) / 2) * world - width / 2 - (navigation?.x ?? 0)), top = Math.round(((minY + maxY) / 2) * world - height / 2 - (navigation?.y ?? 0));
  const tiles: ChatMapTile[] = [];
  for (let y = Math.max(0, Math.floor(top / CHAT_MAP_TILE_PX)); y < across && y * CHAT_MAP_TILE_PX < top + height; y += 1) {
    for (let x = Math.floor(left / CHAT_MAP_TILE_PX); x * CHAT_MAP_TILE_PX < left + width; x += 1) {
      const column = ((x % across) + across) % across;
      const url = CHAT_MAP_TILE_URL.replace('{z}', String(zoom)).replace('{x}', String(column)).replace('{y}', String(y));
      tiles.push({ key: `${zoom}/${x}/${y}`, url, left: x * CHAT_MAP_TILE_PX - left, top: y * CHAT_MAP_TILE_PX - top });
    }
  }
  return { zoom, tiles, pins: points.map((p) => ({ pinNumber: p.pinNumber, name: p.name, koreanName: p.koreanName, left: p.x * world - left, top: p.y * world - top })) };
}

/** Privacy-safe summary for logs: ids, counts, and status only — never coordinates, search terms, or place names. */
export function mapLogSummary(read: ChatMapRead): {
  readonly ok: boolean;
  readonly kind: ChatMapKind | 'fallback';
  readonly placeCount: number;
  readonly pinCount: number;
  readonly overflowCount: number;
} {
  if (!read.ok) {
    return {
      ok: false,
      kind: 'fallback',
      placeCount: read.fallbackPlaces.length,
      pinCount: 0,
      overflowCount: 0,
    };
  }
  return {
    ok: true,
    kind: read.map.kind,
    placeCount: read.map.places.length,
    pinCount: read.map.places.filter((p) => p.pinNumber !== null).length,
    overflowCount: read.map.overflowCount,
  };
}
