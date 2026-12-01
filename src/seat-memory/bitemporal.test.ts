import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invalidateSeatMemory, listSeatMemoriesAsOf, pinSeatMemory, recallSeatMemoriesForTurn, resetSeatMemoryRecallForTest, saveSeatMemory } from './seat-memory.js';

// A test-only floor: all fixture search hits are scored at least one.
const FIXTURE_MIN_SCORE = 1;

describe('seat memory valid-time slice', () => {
  test('synthetic E4: expiry and replacement preserve the audit view', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-e4-'));
    const start = new Date('2020-01-01T00:00:00Z');
    const expiry = new Date(Date.UTC(2020, 1, 1));
    const replacementAt = new Date('2020-03-01T00:00:00Z');
    const firstKnown = new Date('2021-01-01T00:00:00Z');
    const replacedKnown = new Date('2022-01-01T00:00:00Z');
    const save = (name: string, body: string, valid_from: Date, now: Date) =>
      saveSeatMemory({ name, description: `quartz ${name}`, type: 'project', body, valid_from: valid_from.toISOString() }, dir, undefined, { now });
    expect(save('expiring', 'expiry original', start, firstKnown).ok).toBe(true);
    expect(invalidateSeatMemory('expiring', dir, expiry, undefined, replacedKnown)).toBe(true);
    expect(listSeatMemoriesAsOf(dir, new Date(start.getTime() + 1), replacedKnown).map(x => x.body)).toEqual(['expiry original']);
    expect(listSeatMemoriesAsOf(dir, new Date(expiry.getTime() + 1), replacedKnown)).toEqual([]);
    expect(listSeatMemoriesAsOf(dir, new Date(expiry.getTime() + 1), firstKnown).map(x => x.body)).toEqual(['expiry original']);
    expect(save('replacement', 'replacement content', replacementAt, replacedKnown).ok).toBe(true);
    expect(listSeatMemoriesAsOf(dir, new Date(replacementAt.getTime() + 1), replacedKnown).map(x => x.body)).toEqual(['replacement content']);
    expect(readFileSync(join(dir, 'expiring.md'), 'utf8')).toContain('expiry original');
  });
  test('transaction-time correction changes what was known at the same valid instant', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-transaction-'));
    const valid = new Date('2020-06-01T00:00:00Z');
    const first = new Date('2021-01-01T00:00:00Z');
    const correction = new Date('2022-01-01T00:00:00Z');
    const base = { name: 'quartz', description: 'quartz', type: 'project', valid_from: '2020-01-01T00:00:00Z' };
    expect(saveSeatMemory({ ...base, body: 'version A' }, dir, undefined, { now: first }).ok).toBe(true);
    expect(saveSeatMemory({ ...base, body: 'version B' }, dir, undefined, { now: correction }).ok).toBe(true);
    expect(listSeatMemoriesAsOf(dir, valid, first).map(x => x.body)).toEqual(['version A']);
    expect(listSeatMemoriesAsOf(dir, valid, correction).map(x => x.body)).toEqual(['version B']);
  });
  test('invalidation retains transaction-time knowledge before closure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-invalidation-audit-'));
    const first = new Date('2021-01-01T00:00:00Z');
    const closure = new Date('2022-01-01T00:00:00Z');
    const valid = new Date('2020-06-01T00:00:00Z');
    expect(saveSeatMemory({ name: 'quartz', description: 'quartz', type: 'project', body: 'version A', valid_from: '2020-01-01T00:00:00Z' }, dir, undefined, { now: first }).ok).toBe(true);
    expect(invalidateSeatMemory('quartz', dir, new Date('2020-03-01T00:00:00Z'), undefined, closure)).toBe(true);
    expect(listSeatMemoriesAsOf(dir, valid, first).map(x => x.body)).toEqual(['version A']);
    expect(listSeatMemoriesAsOf(dir, valid, closure)).toEqual([]);
  });
  test('original survives invalidation; half-open audit and current recall select replacement', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-'));
    const oldTime = new Date('2020-01-01T00:00:00Z');
    const end = new Date(Date.UTC(2021, 0, 1));
    const old = saveSeatMemory({ name: 'original', description: 'quartz memory original', type: 'project', body: 'quartz memory original policy', valid_from: oldTime.toISOString() }, dir, undefined, { now: oldTime });
    const replacement = saveSeatMemory({ name: 'replacement', description: 'quartz memory replacement', type: 'project', body: 'quartz memory replacement policy', valid_from: end.toISOString() }, dir, undefined, { now: end });
    expect(old.ok && replacement.ok).toBe(true);
    expect(invalidateSeatMemory('original', dir, end, 'replacement')).toBe(true);
    expect(listSeatMemoriesAsOf(dir, new Date('2020-06-01T00:00:00Z')).map(x => x.name)).toEqual(['original']);
    expect(listSeatMemoriesAsOf(dir, end).map(x => x.name)).toEqual(['replacement']);
    const text = readFileSync(join(dir, 'original.md'), 'utf8');
    expect(text).toContain('quartz memory original policy');
    expect(text).toContain('superseded_by: replacement');
    pinSeatMemory('original', dir);
    expect(readFileSync(join(dir, 'original.md'), 'utf8')).toContain('valid_to: 2021-01-01T00:00:00.000Z');
    const recall = recallSeatMemoriesForTurn({ seat: 'TEST', dir, text: 'quartz memory policy', minScore: FIXTURE_MIN_SCORE });
    expect(recall?.names).toContain('replacement');
    expect(recall?.names).not.toContain('original');
  });
  test('real gate supersession retains the original until the future boundary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-gate-'));
    const before = 'PR head 를 보고하기 전에 반드시 pregate 영수증을 받아 두고, 영수증이 없으면 게이트 큐에 올린다';
    const after = 'PR head 를 보고하기 전에 반드시 pregate 영수증을 받아 두고, 영수증이 없으면 게이트 큐에 올리지 않는다';
    const start = new Date('2020-01-01T00:00:00Z');
    const boundary = new Date(Date.now() + 86400000);
    const meta = { kind: '교정', scope: 'seat', sourceEventId: 'repl:s1/request-1', reason: 'test' } as const;
    expect(saveSeatMemory({ name: 'original', description: 'pregate 영수증 정책', type: 'feedback', body: before, valid_from: start.toISOString() }, dir, 'TC', { mode: 'on', meta, now: start }).ok).toBe(true);
    const result = saveSeatMemory({ name: 'replacement', description: 'pregate 영수증 정책', type: 'feedback', body: after, valid_from: boundary.toISOString() }, dir, 'TC', { mode: 'on', meta });
    expect(result).toMatchObject({ ok: true, action: 'superseded', supersedes: 'original' });
    expect(readFileSync(join(dir, 'original.md'), 'utf8')).toContain(before);
    expect(listSeatMemoriesAsOf(dir, new Date(boundary.getTime() - 1)).map(x => x.name)).toEqual(['original']);
    expect(listSeatMemoriesAsOf(dir, boundary).map(x => x.name)).toEqual(['replacement']);
    const recall = recallSeatMemoriesForTurn({ seat: 'TEST', dir, text: 'pregate 영수증 정책', minScore: FIXTURE_MIN_SCORE });
    expect(recall?.names).toEqual(['original']);
  });
  test('same-name update preserves previous revision for audit and current recall', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-update-'));
    const start = new Date('2020-01-01T00:00:00Z');
    const boundary = new Date(Date.now() + 86400000);
    const base = { name: 'quartz-policy', description: 'quartz memory policy', type: 'project' };
    expect(saveSeatMemory({ ...base, body: 'quartz memory original', valid_from: start.toISOString() }, dir, undefined, { now: start }).ok).toBe(true);
    expect(saveSeatMemory({ ...base, body: 'quartz memory replacement', valid_from: boundary.toISOString() }, dir)).toMatchObject({ ok: true, action: 'updated' });
    expect(listSeatMemoriesAsOf(dir, new Date(boundary.getTime() - 1)).map(x => x.body)).toEqual(['quartz memory original']);
    expect(listSeatMemoriesAsOf(dir, boundary).map(x => x.body)).toEqual(['quartz memory replacement']);
    expect(recallSeatMemoriesForTurn({ seat: 'TEST', dir, text: 'quartz memory policy', minScore: FIXTURE_MIN_SCORE })?.block).toContain('quartz memory original');
  });
  test('partial validity update cannot invert the inherited interval', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-'));
    const input = { name: 'bounded', description: 'bounded', type: 'project', body: 'original body', valid_from: '2020-01-01T00:00:00Z', valid_to: '2021-01-01T00:00:00Z' };
    expect(saveSeatMemory(input, dir).ok).toBe(true);
    const before = readFileSync(join(dir, 'bounded.md'), 'utf8');
    expect(saveSeatMemory({ ...input, valid_to: undefined, valid_from: '2022-01-01T00:00:00Z' }, dir).ok).toBe(false);
    expect(readFileSync(join(dir, 'bounded.md'), 'utf8')).toBe(before);
  });
  test('invalid intervals and invalid replacement are rejected without deleting source', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-'));
    expect(saveSeatMemory({ name: 'bad', description: 'bad', type: 'project', body: 'body', valid_from: '2030-01-01', valid_to: '2029-01-01' }, dir).ok).toBe(false);
    saveSeatMemory({ name: 'original', description: 'original', type: 'project', body: 'keep this' }, dir);
    expect(invalidateSeatMemory('original', dir, new Date('2099-01-01'), 'missing')).toBe(false);
    expect(readFileSync(join(dir, 'original.md'), 'utf8')).toContain('keep this');
  });
  test('replacement write failure preserves original card for recall and audit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-write-fail-'));
    const start = new Date(Date.UTC(2020, 0, 1));
    expect(saveSeatMemory({ name: 'original', description: 'quartz memory original', type: 'project', body: 'quartz memory original policy', valid_from: start.toISOString() }, dir, undefined, { now: start }).ok).toBe(true);
    const failed = saveSeatMemory({ name: 'replacement', description: 'quartz memory replacement', type: 'project', body: 'quartz memory replacement policy', valid_from: '2025-01-01T00:00:00Z', valid_to: '2024-01-01T00:00:00Z' }, dir);
    expect(failed.ok).toBe(false);
    expect(readFileSync(join(dir, 'original.md'), 'utf8')).toContain('quartz memory original policy');
    expect(listSeatMemoriesAsOf(dir, new Date(Date.UTC(2021, 0, 1))).map(x => x.name)).toEqual(['original']);
    const recall = recallSeatMemoriesForTurn({ seat: 'TEST-WF', dir, text: 'quartz memory policy', minScore: FIXTURE_MIN_SCORE });
    expect(recall?.names).toEqual(['original']);
  });
  test('concurrent replacement allows only the first invalidation and keeps recall and audit consistent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-concurrent-'));
    const start = new Date(Date.UTC(2020, 0, 1));
    const cutAt = new Date(Date.UTC(2021, 0, 1));
    expect(saveSeatMemory({ name: 'original', description: 'quartz memory original', type: 'project', body: 'quartz memory original policy', valid_from: start.toISOString() }, dir, undefined, { now: start }).ok).toBe(true);
    expect(saveSeatMemory({ name: 'replacement-a', description: 'quartz memory replacement alpha', type: 'project', body: 'quartz memory replacement alpha policy', valid_from: cutAt.toISOString() }, dir, undefined, { now: cutAt }).ok).toBe(true);
    expect(saveSeatMemory({ name: 'replacement-b', description: 'quartz memory replacement beta', type: 'project', body: 'quartz memory replacement beta policy', valid_from: cutAt.toISOString() }, dir, undefined, { now: cutAt }).ok).toBe(true);
    expect(invalidateSeatMemory('original', dir, cutAt, 'replacement-a')).toBe(true);
    expect(invalidateSeatMemory('original', dir, cutAt, 'replacement-b')).toBe(false);
    expect(readFileSync(join(dir, 'original.md'), 'utf8')).toContain('superseded_by: replacement-a');
    expect(listSeatMemoriesAsOf(dir, new Date(Date.UTC(2020, 6, 1))).map(x => x.name)).toEqual(['original']);
    const recall = recallSeatMemoriesForTurn({ seat: 'TEST-CC', dir, text: 'quartz memory policy', minScore: FIXTURE_MIN_SCORE });
    expect(recall?.names).toContain('replacement-a');
    expect(recall?.names).not.toContain('original');
  });
  test('post-replacement restart retains original file and selects replacement on fresh recall', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-bitemporal-restart-'));
    const start = new Date(Date.UTC(2020, 0, 1));
    const cutAt = new Date(Date.UTC(2021, 0, 1));
    expect(saveSeatMemory({ name: 'original', description: 'quartz memory original', type: 'project', body: 'quartz memory original policy', valid_from: start.toISOString() }, dir, undefined, { now: start }).ok).toBe(true);
    expect(saveSeatMemory({ name: 'replacement', description: 'quartz memory replacement', type: 'project', body: 'quartz memory replacement policy', valid_from: cutAt.toISOString() }, dir, undefined, { now: cutAt }).ok).toBe(true);
    expect(invalidateSeatMemory('original', dir, cutAt, 'replacement')).toBe(true);
    resetSeatMemoryRecallForTest();
    expect(readFileSync(join(dir, 'original.md'), 'utf8')).toContain('quartz memory original policy');
    expect(readFileSync(join(dir, 'original.md'), 'utf8')).toContain('superseded_by: replacement');
    expect(listSeatMemoriesAsOf(dir, new Date(Date.UTC(2020, 6, 1))).map(x => x.name)).toEqual(['original']);
    const recall = recallSeatMemoriesForTurn({ seat: 'TEST-RS', dir, text: 'quartz memory policy', minScore: FIXTURE_MIN_SCORE });
    expect(recall?.names).toContain('replacement');
    expect(recall?.names).not.toContain('original');
  });
});
