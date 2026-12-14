import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendReceiptRow, putReceiptRow, readReceiptPrCard } from '../receipt/index.js';

test('the receipt write doors publish the latest card and rebuild a damaged index from the ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-pr-index-'));
  try {
    const ledger = join(root, 'receipts.jsonl');
    const index = join(root, 'cards', 'index.json');
    // This legacy history predates the materialized view.
    appendFileSync(ledger, '{"kind":"review","pr":20,"head":"aaaaaaa","status":"pass"}\n');
    appendReceiptRow(ledger, { kind: 'review', pr: 19, head: 'abc1234', status: 'fail' });
    expect(readReceiptPrCard(ledger, 19)).toEqual({
      card: 'pr-card@1', pr: 19, goal: { id: null }, h: 'abc1234', review: { s: 'fail' },
    });

    putReceiptRow(ledger, {
      kind: 'pregate', pr: 19, goal: 'proof', odi: '0123456789abcdef0123456789abcdef01234567',
      head: 'def5678', status: 'GREEN', at: '2026-12-12T00:00:00Z',
    }, { kinds: ['pregate'], rowFields: ['kind', 'pr', 'goal', 'odi', 'head', 'status', 'at'] });
    appendReceiptRow(ledger, {
      kind: 'train', pr: 19, goal: 'proof', odi: '0123456789abcdef0123456789abcdef01234567',
      head: 'def5678', state: 'boarded',
    });

    const expectedCard = {
      card: 'pr-card@1', pr: 19, goal: { id: 'proof' }, odi: '01234567', h: 'def5678',
      receipt: { s: 'GREEN', row: 'pregate:01234567:1' }, train: { s: 'boarded', row: 'train:01234567:1' },
      updated: '2026-12-12T00:00:00Z',
    } as const;
    const expectedIndex = {
      '19': { odi: '01234567', h: 'def5678', s_receipt: 'GREEN', s_train: 'boarded', updated: '2026-12-12T00:00:00Z' },
      '20': { h: 'aaaaaaa', s_review: 'pass' },
    };
    expect(readReceiptPrCard(ledger, 19)).toEqual(expectedCard);
    expect(JSON.parse(readFileSync(join(root, 'cards', '19.json'), 'utf8'))).toEqual(expectedCard);
    expect(JSON.parse(readFileSync(index, 'utf8'))).toEqual(expectedIndex);

    writeFileSync(index, '{');
    expect(readReceiptPrCard(ledger, 19)).toEqual(expectedCard);
    expect(JSON.parse(readFileSync(index, 'utf8'))).toEqual(expectedIndex);
    expect(readReceiptPrCard(ledger, 404)).toBeNull();

    rmSync(join(root, 'cards', '19.json'));
    expect(readReceiptPrCard(ledger, 19)).toEqual(expectedCard);
    expect(JSON.parse(readFileSync(index, 'utf8'))).toEqual(expectedIndex);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
