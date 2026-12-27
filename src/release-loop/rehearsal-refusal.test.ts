import { expect, test } from 'bun:test';
import { rehearsalReceiptRow } from './release-graph-exec.js';

const failed = { status: 'failed' as const, exit: 1, warnings: [] };
test('explicit unmeasured failures are rehearsal faults regardless of step', () => {
  for (const step of ['pregate', 'cut', 'prepare']) {
    for (const status of ['RED', 'ERROR', 'REFUSED', 'REJECTED', 'RECEIPT_SYNC_RED']) {
      expect(rehearsalReceiptRow(step, failed, JSON.stringify({ status, stages: [] })).fault).toBe('rehearsal');
    }
  }
  for (const log of [
    '', 'unknown', '{broken', '{"status":"RED"}', '{"status":"RED","stages":null}',
    '{"status":"RED","stages":["focused"]}', '{"status":"GREEN","stages":[]}',
    '{"status":"UNKNOWN","stages":[]}',
    '{"status":"RED","stages":[]}\n{"status":"RED","stages":["focused"]}',
    '{"status":"RED","stages":[]}\n{"status":"ERROR"}',
  ]) expect(rehearsalReceiptRow('pregate', failed, log).fault).toBe('product');
  expect(rehearsalReceiptRow('pregate', { status: 'done', exit: 0, warnings: [] }, '{"status":"RED","stages":[]}').fault).toBeNull();
});

test('unavailable pregate host admission is unmeasured, not a product failure', () => {
  const marker = 'PREGATE_HOSTS_UNAVAILABLE: check world facts hosts.pregate-placement\n';
  expect(rehearsalReceiptRow('pregate', { ...failed, exit: 2 }, marker)).toMatchObject({ fault: 'rehearsal', measurement: 'not measured' });
  expect(rehearsalReceiptRow('prepare', { ...failed, exit: 2 }, marker).fault).toBe('product');
  expect(rehearsalReceiptRow('pregate', failed, marker).fault).toBe('product');
  for (const log of ['', 'unknown', '{broken', 'PREGATE_HOSTS_UNAVAILABLE', `prefix ${marker}`]) {
    const row = rehearsalReceiptRow('pregate', { ...failed, exit: 2 }, log);
    expect(row.fault).toBe('product');
    expect(row.measurement).toBeUndefined();
  }
  for (const exit of [null, -1, 0, 1, 3]) {
    const row = rehearsalReceiptRow('pregate', { status: 'failed', exit, warnings: [] }, marker);
    expect(row.fault).toBe('product');
    expect(row.measurement).toBeUndefined();
  }
  expect(rehearsalReceiptRow('pregate', { status: 'done', exit: 0, warnings: [] }, marker).fault).toBeNull();
});
