import { expect, test } from 'bun:test';
import { missionVerbReceiptExit } from './mission-verb-receipt.js';

test('a mission verb is done only with a completed graph receipt', () => {
  expect(missionVerbReceiptExit({ status: 'done', path: ['run', 'done'] })).toBe('done');
  for (const status of ['running', 'paused', 'failed', 'cancelled', 'budget-exceeded', 'awaiting-approval', 'unknown', '']) {
    expect(missionVerbReceiptExit({ status, path: ['run', 'done'] })).not.toBe('done');
  }
  for (const value of [null, {}, { status: 'done', path: [] }, { status: 'done', path: ['done', null] }, { status: 'done', path: 'done' }]) {
    expect(missionVerbReceiptExit(value)).not.toBe('done');
  }
  expect(missionVerbReceiptExit({ status: 'done', path: ['run', 'failed'] })).toBe('failed');
});
