import { expect, test } from 'bun:test';
import { readTable } from './excel-read-table.js';

const job = { file: 'book.xlsx', sheet: 'Inventory', table: 'Stock' };

test('read-only action returns the named rows without a write', () => {
  const result = readTable(job, request => {
    expect(request).not.toHaveProperty('write');
    return { status: 'read', rows: [['Item', 'Qty'], ['Pen', 0]] };
  });
  expect(result).toEqual({ ok: true, result: { table: { name: 'Stock', rows: [['Item', 'Qty'], ['Pen', 0]] }, message: 'The table was read without changing the workbook.' } });
});

test('read-only action fails closed for a write, missing Excel, and malformed receipts', () => {
  let invoked = false;
  const withWrite = { ...job, write: { value: 1 } };
  const invalid = readTable(withWrite, () => { invoked = true; return { status: 'read', rows: [] }; });
  expect(invalid.ok).toBe(false);
  expect(invoked).toBe(false);
  const missing = readTable(job, () => ({ status: 'missing-app' }));
  expect(missing.ok).toBe(false);
  if (!('error' in missing) || !missing.error) throw Error('expected missing Excel error');
  expect(missing.error.code).toBe('missing-excel');
  const malformed = readTable(job, () => ({ status: 'read', rows: [null] } as never));
  expect(malformed.ok).toBe(false);
  const failed = readTable(job, () => { throw Error('failed'); });
  expect(failed.ok).toBe(false);
});
