import { expect, test } from 'bun:test';
import { MsgStore } from './msg-store.js';

const refs = (cell: string, evidence = 'evidence:one') => ['act:judge-sign', `cell:${cell}`, 'code:no-scene', evidence];
const post = (s: MsgStore, from: string, cell: string, body = 'Sign', evidence = 'evidence:one', dedupe = true) =>
  s.post({ from, to: 'JUDGE-BUTLER', kind: 'request', body, refs: refs(cell, evidence) }, { dedupe });
const refuse = (s: MsgStore, id: number, cell: string) => s.recordReceipt({ messageId: id, recipient: 'JUDGE-BUTLER', source: 'loop-agent', state: 'rejected', reason: `code:no-scene ${cell}` });

test('review #49427 ordinary mail paths', () => {
  const failures: string[] = [];
  const check = (part: string, expected: unknown, observed: unknown) => { if (expected !== observed) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const a = post(s, 'OP', 'F1'); refuse(s, a.id, 'F1');
    const changed = post(s, 'OP', 'F1', 'Sign', 'evidence:two');
    check('F1 changed evidence creates a new order', false, !!changed.deduped);
    const bodyOriginal = post(s, 'OP', 'F1-BODY'); refuse(s, bodyOriginal.id, 'F1-BODY');
    check('F1 changed body creates a new order', false, !!post(s, 'OP', 'F1-BODY', 'Sign revised').deduped);
    const first = post(s, 'OP', 'F2'); refuse(s, first.id, 'F2');
    post(s, 'TC', 'F2');
    const retry = post(s, 'OP', 'F2');
    check('F2 sender retry returns own refusal', first.id, retry.id);
    const original = post(s, 'OP', 'F4'); refuse(s, original.id, 'F4');
    const appended = post(s, 'OP', 'F4', 'Sign', 'evidence:two', false);
    check('F4 no-dedupe appends', false, appended.id === original.id);
    const request = s.post({ from: 'TC', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign', refs: refs('F3'), door: 'graph:tc' });
    let rejected = false;
    try { s.post({ from: 'JUDGE-BUTLER', to: 'TC', kind: 'rejection', body: 'invalid reason', replyTo: request.id, door: 'graph:judge' }, { outcome: true }); } catch { rejected = true; }
    check('F3 invalid automated refusal is rejected', true, rejected);
    if (failures.length) throw new Error(failures.join('\u2028'));
  } finally { s.close(); }
});

test('sender-scoped refused sign retry preserves main no-dedupe policy', () => {
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const original = post(s, 'OP', 'SENDER');
    refuse(s, original.id, 'SENDER');
    post(s, 'TC', 'SENDER');
    const retry = post(s, 'OP', 'SENDER', 'Sign', 'evidence:one', false);
    expect(retry.id).toBe(original.id);
    expect(retry.deduped).toBe(true);
    expect(retry.repeatReason).toBe('code:no-scene SENDER');
    expect(s.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 2 });
  } finally { s.close(); }
});

test('each sender receives their own refused order after both are rejected', () => {
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const op = post(s, 'OP', 'BOTH');
    refuse(s, op.id, 'BOTH');
    const tc = post(s, 'TC', 'BOTH');
    refuse(s, tc.id, 'BOTH');
    expect(post(s, 'OP', 'BOTH', 'Sign', 'evidence:one', false).id).toBe(op.id);
    expect(post(s, 'TC', 'BOTH', 'Sign', 'evidence:one', false).id).toBe(tc.id);
    expect(s.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 2 });
  } finally { s.close(); }
});

test('repeated unchanged refused orders remain suppressed without dedupe', () => {
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const original = post(s, 'OP', 'REPEAT', 'Sign', 'evidence:one', false);
    refuse(s, original.id, 'REPEAT');
    const first = post(s, 'OP', 'REPEAT', 'Sign', 'evidence:one', false);
    const second = post(s, 'OP', 'REPEAT', 'Sign', 'evidence:one', false);
    expect(first.id).toBe(original.id);
    expect(second.id).toBe(original.id);
    expect(second.repeatReason).toBe('code:no-scene REPEAT');
    expect(s.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 1 });
  } finally { s.close(); }
});

test('head-matched refusal does not hide a changed order', () => {
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const head = `head:${'a'.repeat(40)}`;
    const order = (cell: string, body: string, evidence: string) => ({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body, refs: [...refs(cell, evidence), head] });
    const initial = s.post(order('HEAD-BODY', 'Sign', 'evidence:one'));
    s.recordReceipt({ messageId: initial.id, recipient: 'JUDGE-BUTLER', source: 'loop-agent', state: 'rejected', reason: 'code:no-scene HEAD-BODY', evidence: head });
    expect(s.post(order('HEAD-BODY', 'Sign', 'evidence:one'), { dedupe: false }).id).toBe(initial.id);
    expect(s.post(order('HEAD-BODY', 'Revised sign', 'evidence:one'), { dedupe: false }).id).not.toBe(initial.id);
    const other = s.post(order('HEAD-EVIDENCE', 'Sign', 'evidence:one'));
    s.recordReceipt({ messageId: other.id, recipient: 'JUDGE-BUTLER', source: 'loop-agent', state: 'rejected', reason: 'code:no-scene HEAD-EVIDENCE', evidence: head });
    expect(s.post(order('HEAD-EVIDENCE', 'Sign', 'evidence:two'), { dedupe: false }).id).not.toBe(other.id);
  } finally { s.close(); }
});

test('automated judge refusal validates the original order before receipt', () => {
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const request = s.post({ from: 'TC', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign', refs: refs('AUTO'), door: 'graph:tc' });
    const reply = { from: 'JUDGE-BUTLER', to: 'TC', kind: 'rejection' as const, replyTo: request.id, door: 'graph:judge' };
    expect(() => s.post({ ...reply, body: 'invalid reason' }, { outcome: true })).toThrow();
    expect(() => s.post({ ...reply, body: 'code:no-scene WRONG' }, { outcome: true })).toThrow();
    expect(s.listReceipts({ messageId: request.id }).some(r => r.state === 'rejected')).toBe(false);
    const result = s.post({ ...reply, body: 'code:no-scene AUTO' }, { outcome: true });
    expect('consumed' in result && result.consumed).toBe('receipt');
    expect(s.listReceipts({ messageId: request.id }).some(r => r.state === 'rejected' && r.reason === 'code:no-scene AUTO')).toBe(true);
  } finally { s.close(); }
});

test('a future refused order is not a retry after the clock moves backwards', () => {
  let now = new Date('2026-01-01T12:01:00.000Z');
  const s = new MsgStore(':memory:', { now: () => now, addressBook: null, readers: null, cosDoor: null });
  try {
    const original = post(s, 'OP', 'FUTURE');
    refuse(s, original.id, 'FUTURE');
    now = new Date('2026-01-01T12:00:00.000Z');
    const next = post(s, 'OP', 'FUTURE', 'Sign', 'evidence:one', false);
    expect(next.id).not.toBe(original.id);
    expect(next.deduped).not.toBe(true);
    expect(s.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 2 });
  } finally { s.close(); }
});

test('direct judge refusal validates before recording a receipt', () => {
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const request = s.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign', refs: refs('DIRECT') });
    expect(() => s.recordReceipt({ messageId: request.id, recipient: 'JUDGE-BUTLER', source: 'loop-agent', state: 'rejected', reason: 'invalid reason' })).toThrow();
    expect(s.listReceipts({ messageId: request.id }).some(r => r.state === 'rejected')).toBe(false);
    const receipt = s.recordReceipt({ messageId: request.id, recipient: 'JUDGE-BUTLER', source: 'loop-agent', state: 'rejected', reason: 'code:no-scene DIRECT' });
    expect(receipt.recorded).toBe(true);
  } finally { s.close(); }
});

test('a changed order from another sender does not hide the original sender refusal', () => {
  const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
  try {
    const original = post(s, 'OP', 'CHANGED-SENDER');
    refuse(s, original.id, 'CHANGED-SENDER');
    const changed = post(s, 'TC', 'CHANGED-SENDER', 'Revised sign', 'evidence:two', false);
    expect(changed.id).not.toBe(original.id);
    const retry = post(s, 'OP', 'CHANGED-SENDER', 'Sign', 'evidence:one', false);
    expect(retry.id).toBe(original.id);
    expect(retry.repeatReason).toBe('code:no-scene CHANGED-SENDER');
    expect(s.db.query('SELECT COUNT(*) AS count FROM msg_messages').get()).toEqual({ count: 2 });
  } finally { s.close(); }
});
