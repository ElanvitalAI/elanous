import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  CHAT_MAP_ATTRIBUTION,
  CHAT_MAP_ATTRIBUTION_URL,
  CHAT_MAP_FIT_PADDING_PX,
  CHAT_MAP_MAX_BYTES,
  CHAT_MAP_MAX_PLACES,
  CHAT_MAP_SINGLE_PLACE_ZOOM,
  CHAT_MAP_TILE_URL,
  computeMapView,
  mapLogSummary,
  parseChatMapPolicy,
  readMapBlock,
} from './chat-map';

describe('chat-map policy & parser', () => {
  test('policy is consumed as YAML text or parsed object and rejects missing values', () => {
    const yaml = readFileSync(join(process.cwd(), 'graphs/policies/chat-map.yaml'), 'utf8');
    const result = parseChatMapPolicy(yaml);
    expect(result).toEqual(parseChatMapPolicy(parse(yaml)));
    expect(result.singlePlaceZoom).toBe(16); // source: graphs/policies/chat-map.yaml
    expect(result.fitPaddingPx).toBe(36); // source: graphs/policies/chat-map.yaml
    expect(parseChatMapPolicy({ ...parse(yaml), single_place_zoom: 7 }).singlePlaceZoom).toBe(7);
    expect(parseChatMapPolicy({ ...parse(yaml), fit_padding_px: 0 }).fitPaddingPx).toBe(0);
    expect(() => parseChatMapPolicy({ ...parse(yaml), fit_padding_px: undefined })).toThrow();
    expect(() => parseChatMapPolicy({ ...parse(yaml), single_place_zoom: -1 })).toThrow();
    expect(() => parseChatMapPolicy('')).toThrow();
  });
  test('constants match graphs/policies/chat-map.yaml', () => {
    const policy = parse(
      readFileSync(join(process.cwd(), 'graphs/policies/chat-map.yaml'), 'utf8'),
    ) as Record<string, unknown>;
    expect(policy.tile_url).toBe(CHAT_MAP_TILE_URL);
    expect(policy.attribution_url).toBe(CHAT_MAP_ATTRIBUTION_URL);
    expect(policy.attribution).toBe(CHAT_MAP_ATTRIBUTION);
    expect(policy.max_places).toBe(CHAT_MAP_MAX_PLACES);
    expect(policy.max_bytes).toBe(CHAT_MAP_MAX_BYTES);
    expect(policy.single_place_zoom).toBe(CHAT_MAP_SINGLE_PLACE_ZOOM);
    expect(policy.fit_padding_px).toBe(CHAT_MAP_FIT_PADDING_PX);
  });

  test('parses three verified places with numbered pins and fits all pins in bounds', () => {
    const block = [
      'title: Tea houses near Gwanghwamun',
      'kind: places',
      'places:',
      '  - name: Dawon',
      '    address: 14 Samcheong-ro',
      '    source: OpenStreetMap',
      '    note: Quiet courtyard',
      '    lat: 37.5812',
      '    lng: 126.9815',
      '  - name: Cha-teul',
      '    address: 26 Bukchon-ro 11na-gil',
      '    source: OpenStreetMap',
      '    note: Hanok view',
      '    lat: 37.5829',
      '    lng: 126.9838',
      '  - name: Osulloc',
      '    address: 45 Insadong-gil',
      '    source: OpenStreetMap',
      '    note: Green tea desserts',
      '    lat: 37.5744',
      '    lng: 126.9849',
    ].join('\n');

    const read = readMapBlock(block);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.map.title).toBe('Tea houses near Gwanghwamun');
    expect(read.map.kind).toBe('places');
    expect(read.map.places.map((p) => p.pinNumber)).toEqual([1, 2, 3]);
    expect(read.map.overflowCount).toBe(0);

    for (const [width, height] of [[720, 208], [340, 208], [200, 208]] as const) {
      const view = computeMapView(read.map.places, width, height)!;
      expect(view.pins.map((p) => p.pinNumber)).toEqual([1, 2, 3]);
      for (const pin of view.pins) {
        expect(pin.left > 0 && pin.left < width && pin.top > 0 && pin.top < height).toBe(true); // source: #64651
      }
      // The pictures cover the whole map, no gap at an edge.
      expect(Math.min(...view.tiles.map((tile) => tile.left))).toBeLessThanOrEqual(0); // source: #64651
      expect(Math.max(...view.tiles.map((tile) => tile.left + 256))).toBeGreaterThanOrEqual(width);
      expect(Math.min(...view.tiles.map((tile) => tile.top))).toBeLessThanOrEqual(0); // source: #64651
      expect(Math.max(...view.tiles.map((tile) => tile.top + 256))).toBeGreaterThanOrEqual(height);
    }
  });

  test('does not assign a pin number to a place without a source', () => {
    const read = readMapBlock([
      'places:',
      '  - name: Verified Cafe',
      '    source: OSM',
      '    lat: 37.57',
      '    lng: 126.98',
      '  - name: Unverified Spot',
      '    address: Somewhere nearby',
      '    lat: 37.58',
      '    lng: 126.99',
    ].join('\n'));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.map.places.map((p) => p.pinNumber)).toEqual([1, null]);
  });

  test('single place stands at street-level zoom', () => {
    const read = readMapBlock([
      'kind: area',
      'places:',
      '  - name: Sejong Center',
      '    address: 175 Sejong-daero',
      '    source: OSM',
      '    lat: 37.5726',
      '    lng: 126.9756',
    ].join('\n'));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const view = computeMapView(read.map.places, 512, 208)!;
    expect(view.zoom).toBe(CHAT_MAP_SINGLE_PLACE_ZOOM);
    expect(Math.round(view.pins[0]!.left)).toBe(256);
    expect(Math.round(view.pins[0]!.top)).toBe(104);
  });

  test('both JSON shapes of earlier answers are read as places; a place without a source or a point has no pin', () => {
    const pins = (value: unknown) => {
      const read = readMapBlock(JSON.stringify(value));
      return read.ok ? read.map.places.map((p) => p.pinNumber) : read.fallbackPlaces;
    };
    const place = { name: 'City Hall', lat: 37.5665, lon: 126.978 };
    expect(pins({ locations: [{ ...place, source: 'https://example.test/a' }, place] })).toEqual([1, null]);
    expect(pins({ ...place, source: 'a guide' })).toEqual([1]);
    expect(pins({ places: [{ ...place, source: 'a guide', lat: 91 }, { ...place, source: 'a guide' }] })).toEqual([null, 1]);
    expect(pins({ locations: [] })).toEqual([]);
    expect(readMapBlock('{broken')).toMatchObject({ ok: false, fallbackPlaces: [] });
    const none = readMapBlock(JSON.stringify(place));
    expect(none.ok && computeMapView(none.map.places, 512, 208)).toBeNull();
  });

  test('caps visible places at 12 and reports overflow count', () => {
    const rows = Array.from({ length: 15 }, (_, i) =>
      `  - name: Place ${i + 1}\n    source: OSM\n    lat: ${37.5 + i * 0.001}\n    lng: ${126.9 + i * 0.001}`,
    ).join('\n');
    const read = readMapBlock(`kind: route\nplaces:\n${rows}`);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.map.places).toHaveLength(12);
    expect(read.map.overflowCount).toBe(3);
  });

  test('malformed block extracts fallback places without throwing', () => {
    const read = readMapBlock([
      'title: Broken tea list',
      'places: [unclosed',
      '  - name: Dawon',
      '    address: 14 Samcheong-ro',
      '    note: Quiet courtyard',
      '  - name: Cha-teul',
      '    address: 26 Bukchon-ro',
    ].join('\n'));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fallbackPlaces).toHaveLength(2);
    expect(read.fallbackPlaces[0]?.name).toBe('Dawon');
    expect(read.fallbackPlaces[1]?.name).toBe('Cha-teul');
  });

  test('log summary contains counts and kind only, never coordinates or place names', () => {
    const read = readMapBlock([
      'title: Secret',
      'places:',
      '  - name: Secret Tea House',
      '    address: 99 Hidden St',
      '    source: OSM',
      '    lat: 37.5812',
      '    lng: 126.9815',
    ].join('\n'));
    const summary = mapLogSummary(read);
    const json = JSON.stringify(summary);
    expect(summary).toEqual({
      ok: true,
      kind: 'places',
      placeCount: 1,
      pinCount: 1,
      overflowCount: 0,
    });
    expect(json).not.toContain('Secret Tea House');
    expect(json).not.toContain('Hidden St');
    expect(json).not.toContain('37.5812');
  });
});
