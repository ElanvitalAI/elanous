import { expect, test } from 'bun:test';
import { classifyLandExit } from './land-graph.js';
import { extractLandRefusalDeaths } from './refusal-deaths.js';

test('GitHub failures remain reportable but cannot supply or overwrite the reason for closing a PR', () => {
  const row = { at: '2026-12-17T01:00:00Z', mode: 'live', head: 'a'.repeat(40), event: 'refused' } as const;
  const { deaths, lastRefusal } = extractLandRefusalDeaths([
    { ...row, pr: 1, cls: 'gh-error', why: 'pr re-read failed' },
    { ...row, pr: 2, cls: 'stale-head' },
    { ...row, pr: 2, event: 'decision', action: 'refuse', cls: 'gh-error', why: 'fetch failed' },
  ], 0, classifyLandExit);
  expect(deaths.map(d => [d.ref, d.cls, d.text])).toEqual([
    ['pr:1', 'gh-error', 'pr re-read failed'],
    ['pr:2', 'stale-head', ''],
    ['pr:2', 'gh-error', 'fetch failed'],
  ]);
  expect([...lastRefusal]).toEqual([[2, 'stale-head']]);
});
