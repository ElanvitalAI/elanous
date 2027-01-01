import { describe, expect, test } from 'bun:test';
import { WebSearchUnavailableError } from '../../web-search/index.js';
import { buildPlacesNearTool, dispatchPlacesNear } from './places-near.js';
import { ToolSafetyError } from './types.js';
import { MAX_LIMIT } from './web-search.js';

const ctx = () => ({ cwd: process.cwd(), signal: new AbortController().signal });

describe('PlacesNear daemon tool', () => {
  test('spec exposes PlacesNear with required query parameter', () => {
    const spec = buildPlacesNearTool();
    expect(spec.name).toBe('PlacesNear');
    expect(spec.parameters.required).toEqual(['query']);
  });

  test('dispatchPlacesNear combines query and near, clamps limit, and maps hits', async () => {
    const seen: Array<{ query: string; limit?: number }> = [];
    const result = await dispatchPlacesNear(
      { query: 'pharmacy', near: 'Gangnam Station', limit: MAX_LIMIT + 1 }, // source: src/boot/daemon-tools/web-search.ts
      ctx(),
      async (input) => {
        seen.push(input);
        return {
          providerName: 'stub',
          durationMs: 0,
          hits: [{ url: 'https://example.test/p1', title: 'Central Pharmacy', snippet: 'Open 24h' }],
        };
      },
    );

    expect(seen).toEqual([{ query: 'pharmacy near Gangnam Station', limit: MAX_LIMIT }]); // source: src/boot/daemon-tools/web-search.ts
    expect(result).toEqual({
      query: 'pharmacy',
      near: 'Gangnam Station',
      providerName: 'stub',
      places: [{ name: 'Central Pharmacy', url: 'https://example.test/p1', snippet: 'Open 24h' }],
      numPlaces: 1,
    });
  });

  test('dispatchPlacesNear rejects empty query and maps unavailable search errors', async () => {
    await expect(dispatchPlacesNear({ query: '   ' }, ctx())).rejects.toThrow('query is required');
    await expect(
      dispatchPlacesNear({ query: 'cafe' }, ctx(), async () => {
        throw new WebSearchUnavailableError([], []);
      }),
    ).rejects.toBeInstanceOf(ToolSafetyError);
  });
});
