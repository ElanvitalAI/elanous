import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemBusyWith } from './hand-back.js';

const pr = 51099, head = 'a'.repeat(40), now = Date.parse('2026-12-26T12:00:00Z'), limit = 3_600_000; // source: #58333 synthetic one-hour run limit
const row = (event: string, fields: Record<string, unknown> = {}) => JSON.stringify({ at: new Date(now - 1000).toISOString(), event, ...fields });

test('only a begun merge of this head is busy until it ends or the server restarts', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-busy-')), ledger = join(root, 'train.jsonl');
  const busy = () => systemBusyWith(root, ledger, pr, head, '', now, limit);
  const take = row('train.take', { prs: [pr] });
  try {
    const start = row('train.merge-start', { pr, head });
    writeFileSync(ledger, take + '\n');
    expect(busy()).toBe('');
    writeFileSync(ledger, `${take}\n${start}\n`);
    expect(busy()).toContain('merge');
    for (const end of [row('train.merge-end', { pr, head }), row('train.serve-restart-reconcile')]) {
      writeFileSync(ledger, `${take}\n${start}\n${end}\n`);
      expect(busy()).toBe('');
    }
    writeFileSync(ledger, `${take}\n${row('train.merge-start', { pr, head: 'b'.repeat(40) })}\n`);
    expect(busy()).toBe('');
    writeFileSync(ledger, `${take}\n${start}\n`);
    expect(systemBusyWith(root, ledger, pr, head, '', now + limit, limit)).toContain('merge');

  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only the ledger tail is read and malformed rows naming this PR fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-tail-')), ledger = join(root, 'train.jsonl');
  const busy = () => systemBusyWith(root, ledger, pr, head, '', now, limit);
  try {
    writeFileSync(ledger, `{"pr":${pr}, broken${'x'.repeat(8 * 1024 * 1024)}\n${row('train.merge-start', { pr, head })}\n{ unrelated\n`);
    expect(busy()).toContain('merge');
    writeFileSync(ledger, `${row('train.take', { prs: [pr] })}\n{"pr":${pr}, broken\n`);
    expect(busy).toThrow('the train ledger cannot be read');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
