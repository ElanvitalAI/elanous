import { expect, test } from 'bun:test';
import { MsgStore } from '../src/msg/msg-store.js';

test('automated door responses update the original receipt ledger without creating mail rows', () => {
  const store = new MsgStore(':memory:');
  try {
    const original = store.post({ from: 'MK', to: 'UX', body: 'Please process this request', kind: 'request', door: 'mk-door' });
    store.post({ from: 'UX', to: 'MK', body: 'Received', kind: 'reply', replyTo: original.id, door: 'ux-door' });
    expect(store.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 1 });
    expect(store.db.query("SELECT COUNT(*) AS count FROM msg_receipts WHERE message_id = ? AND recipient = 'UX' AND state = 'accepted'").get(original.id)).toEqual({ count: 1 });
  } finally {
    store.close();
  }
});

test('door rejections and structured templates are receipts on their own requests', () => {
  const store = new MsgStore(':memory:');
  try {
    const rejected = store.post({ from: 'MK', to: 'UX', body: 'Apply this change', kind: 'request', door: 'mk-door' });
    const templated = store.post({ from: 'MK', to: 'UX', body: 'Inspect this PR', kind: 'request', door: 'mk-door', refs: ['pr:45657'] });
    store.post({ from: 'UX', to: 'MK', body: 'Missing input', kind: 'rejection', replyTo: rejected.id, door: 'ux-door' });
    store.post({ from: 'UX', to: 'MK', body: 'Request received', kind: 'template', refs: ['pr:45657'], door: 'ux-door' });
    expect(store.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 2 });
    expect(store.db.query("SELECT state, reason, evidence FROM msg_receipts WHERE state != 'posted' ORDER BY id").all()).toEqual([
      { state: 'rejected', reason: 'Missing input', evidence: null },
      { state: 'accepted', reason: null, evidence: 'Request received' },
    ]);
    expect(store.getMessage(templated.id)?.door).toBe('mk-door');
  } finally {
    store.close();
  }
});

test('a historical automated reply and repeated scheduled wakes create no echo', () => {
  const store = new MsgStore(':memory:');
  try {
    const root = store.post({ from: 'MK', to: 'UX', body: 'Inspect this change', kind: 'request', door: 'mk-door' });
    const oldReply = store.post({ from: 'UX', to: 'MK', body: 'Already working on it', kind: 'reply', replyTo: root.id });
    store.db.query('UPDATE msg_messages SET door = ? WHERE id = ?').run('ux-door', oldReply.id);
    for (let tick = 0; tick < 3; tick += 1) {
      store.post({ from: 'MK', to: 'UX', body: 'Thanks', kind: 'reply', door: 'mk-door', replyTo: oldReply.id }, { dedupe: true });
      store.post({ from: 'MK', to: 'MK', body: 'Timer fired', kind: 'wake', door: 'timer' });
    }
    expect(store.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 2 });
    expect(store.db.query('SELECT state FROM msg_receipts ORDER BY id').all()).toEqual([{ state: 'posted' }, { state: 'posted' }]);
  } finally {
    store.close();
  }
});

test('manual messages and action requests still arrive through post', () => {
  const store = new MsgStore(':memory:');
  try {
    const root = store.post({ from: 'MK', to: 'UX', body: 'Inspect the report', kind: 'request', door: 'mk-door' });
    store.post({ from: 'UX', to: 'MK', body: 'Manual reply', kind: 'reply', replyTo: root.id });
    const manual = store.post({ from: 'MK', to: 'UX', body: 'A manual request', kind: 'request' });
    store.post({ from: 'UX', to: 'MK', body: 'Reply to a manual sender', kind: 'reply', door: 'ux-door', replyTo: manual.id });
    store.post({ from: 'UX', to: 'MK', body: 'Please fix the report', kind: 'reply', intent: 'request', replyTo: root.id, door: 'ux-door' });
    store.post({ from: 'MK', to: 'MK', body: 'Run the validation', kind: 'request', door: 'timer' });
    expect(store.db.query('SELECT body FROM msg_messages ORDER BY id').all()).toEqual([
      { body: 'Inspect the report' },
      { body: 'Manual reply' },
      { body: 'A manual request' },
      { body: 'Reply to a manual sender' },
      { body: 'Please fix the report' },
      { body: 'Run the validation' },
    ]);
  } finally {
    store.close();
  }
});
