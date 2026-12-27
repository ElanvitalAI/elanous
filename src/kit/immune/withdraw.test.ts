import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgerPath, loadMemoryPolicy, readMemory, recall, recordMemory, rememberTreatment, withdrawMemory } from './memory-ledger.js';

test('withdrawal is append-only, idempotent, excludes dependent lessons and rejects absent keys', () => {
  const root = mkdtempSync(join(tmpdir(), 'withdraw-memory-'));
  try {
    recordMemory({ kind: 'b-memory', key: 'one', at: '2026-12-22T20:03:00Z', body: {} }, root);
    recordMemory({ kind: 'b-memory', key: 'lesson', at: '2026-12-22T20:28:00Z', body: { type: 'subagent-lesson', evidence: ['one', 'two'] } }, root);
    const before = readFileSync(ledgerPath(root), 'utf8');
    expect(() => withdrawMemory('missing', 'reason', root)).toThrow('Unknown immune memory key');
    expect(() => withdrawMemory('one', ' ', root)).toThrow('required');
    expect(readFileSync(ledgerPath(root), 'utf8')).toBe(before);
    withdrawMemory('one', 'false entry', root);
    withdrawMemory('one', 'false entry', root);
    const after = readFileSync(ledgerPath(root), 'utf8');
    expect(after.startsWith(before)).toBe(true);
    expect(after.trimEnd().split('\n')).toHaveLength(3);
    expect(JSON.parse(after.trimEnd().split('\n')[2]!)).toMatchObject({ kind: 'invalidation', key: 'one', body: { reason: 'false entry' } });
    expect(readMemory(root)).toEqual([]);
    writeFileSync(ledgerPath(root), after + '{broken\n');
    expect(() => readMemory(root)).toThrow();
    expect(() => withdrawMemory('one', 'retry', root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a later independent receipt is recalled after the earlier evidence is withdrawn', () => {
  const root = mkdtempSync(join(tmpdir(), 'withdraw-memory-revival-'));
  try {
    const signature = { zone: 'queue' as const, antigen: 'synthetic', cause: 'failure', target: 'job' };
    const seed = { signature, treatment: { action: 'retry', target: 'job', undo: 'stop' }, reason: 'synthetic' };
    recordMemory(rememberTreatment(seed, { at: '2026-12-22T20:03:00Z', eventId: 'before', result: 'success' }), root);
    withdrawMemory('queue:synthetic:failure', 'false entry', root);
    recordMemory(rememberTreatment(seed, { at: '2026-12-22T20:04:00Z', eventId: 'after', result: 'success' }), root);

    const rows = readMemory(root);
    expect(rows.map(row => row.body.eventId)).toEqual(['after']);
    expect(recall(signature, rows, loadMemoryPolicy(), Date.parse('2026-12-22T20:05:00Z')))
      .toMatchObject({ kind: 'hit', row: { key: 'queue:synthetic:failure', body: { lastSuccess: '2026-12-22T20:04:00Z' } } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
