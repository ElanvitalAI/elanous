import { describe, expect, test } from 'bun:test';
import type { Failure } from './index.js';
import { failureRetro } from './retro.js';

const now = Date.parse('2026-12-22T12:00:00Z');
const day = 86_400_000;
const row = (id: string, submitted: number, line: string): Failure => ({ id, submitted, line, kind: 'test', count: 1, status: 'new' });

describe('failure retrospective', () => {
  test('empty input remains unambiguous', () => {
    const retro = failureRetro([], '', now);
    expect(retro.incidents).toBe(0);
    expect(retro.repeats).toEqual([]);
    expect(retro.line).toContain('No incidents in window');
  });
  test('excludes the seven-day boundary and future, preserves diagnostics and ranks open groups', () => {
    const rows = [row('a', now - day, 'network timeout'), row('b', now - 2 * day, 'network timeout'),
      row('c', now - 3 * day, 'disk failure'), row('d', now - 4 * day, 'disk failure'),
      row('boundary', now - 7 * day, 'network timeout'), row('future', now + 1, 'network timeout')];
    rows[2]!.closed = now - 1;
    const retro = failureRetro(rows, '', now);
    expect(retro.incidents).toBe(4);
    expect(retro.repeats.map(g => [g.identity, g.open, g.incidents])).toEqual([
      ['diagnostic "network timeout"', 2, 2], ['diagnostic "disk failure"', 1, 2],
    ]);
    expect(retro.line).toContain('test · diagnostic "network timeout" · 2 open of 2');
    expect(retro.line).toContain('test · diagnostic "disk failure" · 1 open of 2');
  });
});
