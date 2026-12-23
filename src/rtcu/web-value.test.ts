import { describe, expect, test } from 'bun:test';
import { askedAddress, readWebValue } from './web-value';

const origin = `https://${['example', 'test'].join('.')}`;
const url = `${origin}/price`;
describe('web values', () => {
  test('accepts exactly one address', () => {
    expect(askedAddress(`Read ${origin}/a.`)).toBe(`${origin}/a`);
    expect(askedAddress(`Read ${origin} and ${origin}/other`)).toBeNull();
  });
  test('keeps a verifiable quote and source', async () => {
    const say = `Read the price at ${url}`;
    expect(await readWebValue({ say, url }, {
      pageText: async () => ({ url, text: 'Price: 1,482.50' }), pick: async () => '1,482.50',
    }, () => new Date('2026-01-01T00:00:00.000Z'))).toEqual({ ok: true, web: { value: '1482.5', quote: '1,482.50', url, readAt: '2026-01-01T00:00:00.000Z' } });
  });
  test('refuses an invented value', async () => {
    const say = `Read ${url}`;
    expect(await readWebValue({ say, url }, {
      pageText: async () => ({ url, text: 'Unavailable' }), pick: async () => '1,482.50',
    }, () => new Date())).toEqual({ ok: false, why: 'The requested value was not found on the page.' });
  });
  test('refuses unknown and spreadsheet commands, and preserves decimal precision', async () => {
    const say = `Read ${url}`;
    const read = (text: string, picked: string) => readWebValue({ say, url }, {
      pageText: async () => ({ url, text }), pick: async () => picked,
    }, () => new Date('2026-01-01T00:00:00.000Z'));
    expect((await read('Unknown', 'Unknown')).ok).toBe(false);
    expect((await read('=SUM(A1:A2)', '=SUM(A1:A2)')).ok).toBe(false);
    expect(await read('9,007,199,254,740,993.50', '9,007,199,254,740,993.50')).toEqual({ ok: true, web: { value: '9007199254740993.5', quote: '9,007,199,254,740,993.50', url, readAt: '2026-01-01T00:00:00.000Z' } });
  });
});
