// LAND-GRAPH-MAILBOX-DEAD-LETTER-1 — a loop-only request addressed to LAND-GRAPH resolves to TRAIN-MANAGER
// with LAND-GRAPH recorded as its original recipient (forwarded-from ref); unknown addresses stay unforwarded.
import { expect, test } from 'bun:test';
import { MsgStore } from '../../msg/msg-store.js';
import { addressVerdict, readMailAddressBook, BUILTIN_MAIL_ADDRESSES_FILE } from './addresses.js';

const book = readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]);

test('the shipped mail address book loads without errors', () => {
  expect(book.problems).toEqual([]);
});

test('LAND-GRAPH mail reaches TRAIN-MANAGER with the original recipient recorded', () => {
  const store = new MsgStore(':memory:', { addressBook: book });
  try {
    const message = store.post({ from: 'HAND-1', to: 'LAND-GRAPH', kind: 'request', body: 'land graph status?' });
    expect(message.to).toBe('TRAIN-MANAGER');
    expect(message.refs).toContain('forwarded-from:LAND-GRAPH');
  } finally {
    store.close();
  }
});

test('unknown addresses are not forwarded by the book', () => {
  const v = addressVerdict(book, { from: 'HAND-1', to: 'SOMEONE-UNKNOWN', kind: 'request', seatTurn: true });
  expect(v.action).toBe('pass');
});
