import { describe, expect, test } from 'bun:test';
import * as facade from './index.js';
import * as engine from './engine.js';
import * as waits from './waits.js';

describe('review-loop public facade', () => {
  test('re-exports the same runtime bindings from each responsibility module', () => {
    const expected = { ...engine, ...waits };
    expect(Object.keys(facade).sort()).toEqual(Object.keys(expected).sort());
    for (const [name, value] of Object.entries(expected)) {
      expect((facade as Record<string, unknown>)[name]).toBe(value);
    }
  });
});
