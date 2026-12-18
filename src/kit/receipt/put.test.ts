import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { putReceiptRow } from './index.js';
import { loadReceiptLedgerShape } from './ledger-policy.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const ledgerIn = () => { const d = mkdtempSync(join(tmpdir(), 'receipt-put-')); dirs.push(d); return join(d, 'receipts.jsonl'); };
const ODI = 'aa11bb22cc33dd44ee55ff6600112233445566ff';
const HEAD = '0123456789abcdef0123456789abcdef01234567';
const shape = loadReceiptLedgerShape();

test('the policy declares the one ledger and the receipt kinds (no kind list in code)', () => {
  expect(shape.ledger).toBe('land-graph/receipts.jsonl');
  expect(shape.kinds).toEqual(['contract', 'proof', 'pregate', 'review', 'train', 'land', 'hold', 'waiver', 'repair', 'carry']);
});

test('put names each receipt by its row id · a twin of the same PR folds · another PR on the same own diff is marked', () => {
  const ledger = ledgerIn();
  const base = { kind: 'pregate', goal: 'g', pr: 7, odi: ODI, head: HEAD, status: 'GREEN' };
  expect(putReceiptRow(ledger, base, shape)).toEqual({ id: 'pregate:aa11bb22:1', written: true, twin: false, duplicateOf: [] });
  expect(putReceiptRow(ledger, { ...base, head: 'fedcba9876543210fedcba9876543210fedcba98' }, shape)).toEqual({ id: 'pregate:aa11bb22:1', written: false, twin: true, duplicateOf: [] });
  expect(putReceiptRow(ledger, { ...base, status: 'RED' }, shape)).toMatchObject({ id: 'pregate:aa11bb22:2', written: true, twin: false });
  expect(putReceiptRow(ledger, { ...base, pr: 8 }, shape)).toEqual({ id: 'pregate:aa11bb22:3', written: true, twin: false, duplicateOf: [7] });
  const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  expect(rows.map(r => [r.id, r.pr, r.status, r.dupOf ?? null])).toEqual([
    ['pregate:aa11bb22:1', 7, 'GREEN', null], ['pregate:aa11bb22:2', 7, 'RED', null], ['pregate:aa11bb22:3', 8, 'GREEN', [7]],
  ]);
});

test('an undeclared kind, an undeclared row field or a missing head is refused and nothing is written', () => {
  const ledger = ledgerIn();
  expect(() => putReceiptRow(ledger, { kind: 'review', goal: null, pr: 7, odi: ODI, head: HEAD, verdictText: 'long prose' }, shape)).toThrow('row_fields');
  expect(() => putReceiptRow(ledger, { kind: 'gossip', goal: null, pr: 7, odi: ODI, head: HEAD }, shape)).toThrow('not declared');
  expect(() => putReceiptRow(ledger, { kind: 'review', goal: null, pr: 7, odi: ODI, head: '' }, shape)).toThrow('head');
  expect(() => readFileSync(ledger, 'utf8')).toThrow();
});

test('the existing life-chain writers (train · land rows) mark another PR on the same own diff too', async () => {
  const { appendReceiptRow, readReceiptRows } = await import('./index.js');
  const ledger = ledgerIn();
  putReceiptRow(ledger, { kind: 'pregate', goal: 'g', pr: 7, odi: ODI, head: HEAD, status: 'GREEN' }, shape);
  appendReceiptRow(ledger, { kind: 'train', goal: 'g', pr: 9, odi: ODI, head: HEAD });
  expect(readReceiptRows<{ pr: number; dupOf?: number[] }>(ledger).map(r => [r.pr, r.dupOf ?? null])).toEqual([[7, null], [9, [7]]]);
});
