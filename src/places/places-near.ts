import type { PlaceBookShop } from '../../scripts/places/make-place-book.js';

/** A named anchor from a local place index. Several anchors may share a name. */
export interface NamedPlace {
  readonly name: string;
  readonly address: string;
  readonly lat: number;
  readonly lon: number;
}

export interface NearbyBook {
  readonly source: string;
  readonly date: string;
  readonly places: readonly NamedPlace[];
  readonly shops: readonly PlaceBookShop[];
}

export type NearbyResult =
  | { readonly status: 'clarify'; readonly candidates: readonly NamedPlace[] }
  | { readonly status: 'not-found' }
  | { readonly status: 'ok'; readonly source: string; readonly date: string; readonly limitations: string; readonly results: readonly { readonly name: string; readonly branch: string; readonly address: string; readonly distanceMeters: number }[] };

const MAX_ROWS = 20; // not-policy: maximum rows in the tool contract
const EARTH_RADIUS_METERS = 6_371_000; // not-policy: mean Earth radius used by the haversine formula
const HALF_TURN = 180; // not-policy: degrees in half a circle

function validPoint(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180; // not-policy: latitude and longitude bounds in degrees
}

function distanceMeters(a: NamedPlace, b: PlaceBookShop): number {
  const radians = Math.PI / HALF_TURN;
  const dLat = (b.lat - a.lat) * radians;
  const dLon = (b.lon - a.lon) * radians;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(dLon / 2) ** 2; // not-policy: halves in the haversine formula
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(Math.min(1, h))); // not-policy: haversine conversion and floating-point clamp
}

/** Pure lookup over already-loaded local data. Never falls back to a web search. */
export function placesNear(book: NearbyBook, query: { readonly place: string; readonly kind: string; readonly distanceMeters: number }): NearbyResult {
  const place = query.place.trim();
  const kind = query.kind.trim();
  if (!place || !kind || !Number.isFinite(query.distanceMeters) || query.distanceMeters <= 0) throw new Error('place, kind and a positive distance are required');
  const anchors = book.places.filter(p => p.name.trim() === place && validPoint(p.lat, p.lon));
  if (!anchors.length) return { status: 'not-found' };
  if (anchors.length > 1) return { status: 'clarify', candidates: anchors };
  const anchor = anchors[0]!;
  const results = book.shops
    .filter(shop => shop.category.trim() === kind && validPoint(shop.lat, shop.lon))
    .map(shop => ({ shop, distance: distanceMeters(anchor, shop) }))
    .filter(row => row.distance <= query.distanceMeters)
    .sort((a, b) => a.distance - b.distance || a.shop.name.localeCompare(b.shop.name) || a.shop.roadAddress.localeCompare(b.shop.roadAddress))
    .slice(0, MAX_ROWS)
    .map(({ shop, distance }) => ({ name: shop.name, branch: shop.branch, address: shop.roadAddress, distanceMeters: Math.round(distance) }));
  return { status: 'ok', source: book.source, date: book.date, limitations: 'Opening hours, prices and reviews are not in this list.', results };
}
