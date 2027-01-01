import { expect, test } from 'bun:test';
import { evaluatePredicate, type ConditionProbes, type Predicate } from './trigger-conditions.js';

const probes: ConditionProbes = {
  now: () => new Date('2026-12-22T16:08:00.000Z'),
  watch: async () => null,
  mtimeMs: () => null,
  readJson: (path) => path === '/pending' ? { pending: 'yes' } : undefined,
  readLines: () => [],
  cells: async () => [],
  idleSeats: async () => [],
  landedCount: async () => 0,
  handsUpCount: async () => 0,
  publishedVersions: async () => [],
  installedVersion: async () => null,
};
const options = { expand: (path: string) => path, sinceIso: '2026-12-22T16:00:00.000Z' };
const yes: Predicate = { kind: 'json-field', path: '/pending', field: 'pending', equals: 'yes' };
const no: Predicate = { kind: 'json-field', path: '/pending', field: 'pending', equals: 'no' };
const unknown: Predicate = { kind: 'json-field', path: '/wave', field: 'phase', equals: 'waiting' };

test('any fires from an independently proven branch while preserving unreadable evidence', async () => {
  for (const of of [[yes, unknown], [unknown, yes]]) {
    const result = await evaluatePredicate({ kind: 'any', of }, probes, options);
    expect(result.met).toBe(true);
    expect(result.unknown).toBeUndefined();
    expect(result.key).toBe('/pending#pending=yes');
    expect(result.evidence).toContain('/wave phase unreadable or missing');
  }
});

test('unknown never becomes a positive result without a proven alternative', async () => {
  for (const predicate of [
    { kind: 'any', of: [no, unknown] },
    { kind: 'all', of: [yes, unknown] },
    { kind: 'not', of: { kind: 'any', of: [no, unknown] } },
  ] as Predicate[]) {
    const result = await evaluatePredicate(predicate, probes, options);
    expect(result.met).toBe(false);
    expect(result.unknown).toBe(true);
  }
});
