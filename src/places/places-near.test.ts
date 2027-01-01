import { describe, expect, test } from 'bun:test';
import { placesNear, type NearbyBook } from './places-near.js';
import { toolSurface } from '../boot/daemon-tools/index.js';
import { dispatchPlacesNear } from '../boot/daemon-tools/places-near.js';

const book: NearbyBook = {
  source: 'played place book', date: '2026-12-30',
  places: [{ name: '광장', address: '서울 광장', lat: 37.5, lon: 127 }],
  shops: Array.from({ length: 25 }, (_, i) => ({
    name: `약국${24 - i}`, branch: '', category: '약국', roadAddress: `서울 ${i}`, building: '', neighbourhood: '', lat: 37.5 + (24 - i) * 0.00001, lon: 127,
  })),
};

test('local arguments do not fall through to web search on either surface', async () => {
  const ctx = { cwd: process.cwd(), signal: new AbortController().signal };
  for (const kind of ['readonly', 'chat'] as const) {
    const surface = toolSurface(kind);
    expect(surface.specs.filter(spec => spec.name === 'PlacesNear')).toHaveLength(1);
    expect(await surface.dispatch('PlacesNear', { place: 'square' }, ctx)).toEqual({ status: 'invalid', message: 'A place, kind and positive distance are required.' });
  }
  let called = false;
  const result = await dispatchPlacesNear({ query: 'cafe', place: 'square' }, ctx, async () => {
    called = true;
    throw new Error('must not search');
  });
  expect(result).toEqual({ status: 'invalid', message: 'A place, kind and positive distance are required.' });
  expect(called).toBe(false);
});

describe('placesNear', () => {
  test('filters, orders, caps and attributes local results', () => {
    const result = placesNear(book, { place: '광장', kind: '약국', distanceMeters: 300 });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error(`expected ok, saw ${result.status}`);
    expect(result.results).toHaveLength(20);
    expect(result.results.slice(0, 5).map(row => row.name)).toEqual(['약국0', '약국1', '약국2', '약국3', '약국4']);
    expect(result.source).toBe('played place book');
    expect(result.date).toBe('2026-12-30');
    expect(result.limitations).toContain('Opening hours');
    expect(placesNear(book, { place: '광장', kind: '없는 업종', distanceMeters: 300 })).toMatchObject({ status: 'ok', results: [] });
  });
  test('asks for clarification for duplicate names and does not guess unknown names', () => {
    const duplicate = { ...book, places: [...book.places, { name: '광장', address: '다른 광장', lat: 36, lon: 128 }] };
    expect(placesNear(duplicate, { place: '광장', kind: '약국', distanceMeters: 300 })).toMatchObject({ status: 'clarify', candidates: duplicate.places });
    expect(placesNear(book, { place: '모르는 곳', kind: '약국', distanceMeters: 300 })).toEqual({ status: 'not-found' });
  });
});
