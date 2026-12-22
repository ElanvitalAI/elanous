// LOOP-TAB-PARITY · the loop agent's own-inbox door (src/loop-agent/own-inbox.ts) — expectations are independent literals (rule 11).
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { busPost, readBus } from '../op-context-bus/bus.js';
import { answerOwnInbox, busItemFor, mailDigestItemIds, oneLineReply, pendingOwnMail } from './own-inbox.js';

const root = mkdtempSync(join(tmpdir(), 'own-inbox-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => { const dir = join(root, `u${++n}`); return { dir, store: new MsgStore(join(dir, 'msg', 'messages.db')) }; };
const states = (s: MsgStore, id: number) => s.listReceipts({ messageId: id }).filter(r => r.recipient === 'COS').map(r => `${r.state}:${r.source}`);

test('mail digest counts normal and urgent rows, never body mentions or refs', () => {
  const text = '- b-first decision OP: see b-other [bus:b-hidden]\n- P0 b-next handoff TC: ready';
  expect([...mailDigestItemIds(text)]).toEqual(['b-first', 'b-next']);
  expect(mailDigestItemIds(null).size).toBe(0);
});

test('oneLineReply: the voice tail is dropped, lines join with « · », the mail id is cited once', () => {
  expect(oneLineReply('OP 대기열 3통.\n가장 오래된 #12\n— 근거: mail:7 · OP 비서실장(COS · L0 OP)', 7)).toBe('OP 대기열 3통. · 가장 오래된 #12 · 근거 msg:7');
  expect(oneLineReply('이미 msg:9 를 봤다', 9)).toBe('이미 msg:9 를 봤다');
  expect(oneLineReply('', 3)).toBe('(빈 답) · 근거 msg:3');
});

test('busItemFor: decision intent → decision · request with a done condition → commitment · else nothing', () => {
  expect(busItemFor({ intent: 'decision', kind: 'question' })).toBe('decision');
  expect(busItemFor({ intent: 'request', kind: 'request', doneWhen: '답 한 줄' })).toBe('commitment');
  expect(busItemFor({ intent: 'request', kind: 'question' })).toBe(null);
  // TM-ORDER-COMMITMENT-CLOSE: a request with a reply-duty deadline (no done condition) is an order → a commitment row
  expect(busItemFor({ intent: 'request', kind: 'request', deadlineAt: '2026-12-20T10:00:00.000Z' })).toBe('commitment');
  expect(busItemFor({ intent: 'info', kind: 'info' })).toBe(null);
});

test('a tab question → delivered → one-line reply (reply_to) → seen ⊕ ack · a done-bound request → bus commitment · a ✋ is not this door', async () => {
  const { dir, store } = fresh();
  try {
    const q = store.post({ from: 'BRD', to: 'COS', kind: 'question', body: 'OP 대기열 몇 통?' }).id;
    const r = store.post({ from: 'TC', to: 'COS', kind: 'request', intent: 'request', doneWhen: 'OP 앞 판정 우편 0', body: '판정 우편 접어 주세요' }).id;
    const d = store.post({ from: 'OP', to: 'COS', kind: 'request', intent: 'decision', body: '오늘 컷 늦출까?' }).id;
    const hand = store.post({ from: 'HAND-05', to: 'COS', kind: 'request', refs: ['block:b-1', 'reason:HUMAN_DECISION', 'seat:HAND-05'], body: '[✋ NEED HUMAN · HAND-05] 범위?' }).id;
    const voiced: number[] = [];
    const rep = await answerOwnInbox({ address: 'COS', store, l0: 'OP', now: new Date(),
      voice: async (m) => { voiced.push(Number(m.id)); return { reply: `답 ${m.id}\n둘째 줄\n— 근거: mail:${m.id} · OP 비서실장`, refs: [`mail:${m.id}`], folded: false }; },
      bus: (item, space) => { const res = busPost(dir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; } });
    expect(voiced).toEqual([d, r, q]); // questions first, newest first (LOOP-TAB-PARITY step 2 · SLA)
    expect(rep).toMatchObject({ read: 3, answered: 3, seen: 3, failed: [] });
    for (const id of [q, r, d]) {
      const replies = store.listReplies(id).filter(m => m.from === 'COS');
      expect(replies.length).toBe(1);
      expect(replies[0]!.body).toBe(`답 ${id} · 둘째 줄 · 근거 msg:${id}`);
      expect(replies[0]!.refs).toEqual([`msg:${id}`]);
      expect(states(store, id)).toEqual(['posted:ledger', 'delivered:loop-agent', 'seen:loop-agent', ...(id === d ? [] : ['accepted:loop-agent'])]);
      expect(store.explicitAck('COS', id)).toBe('acked');
    }
    expect(states(store, hand)).toEqual(['posted:ledger']);
    const bus = readBus(dir, 'OP').map(i => [i.type, i.from, i.owner ?? null, i.doneWhen ?? null, i.refs[0]]);
    expect(bus).toEqual([['decision', 'COS', null, null, `msg:${d}`], ['commitment', 'COS', 'COS', 'OP 앞 판정 우편 0', `msg:${r}`]]);
    // the next tick owes nothing
    expect(pendingOwnMail(store, 'COS', Date.now())).toEqual([]);
    const again = await answerOwnInbox({ address: 'COS', store, l0: 'OP', now: new Date(), voice: async () => { throw new Error('not called'); } });
    expect(again).toMatchObject({ read: 0, answered: 0 });
  } finally { store.close(); }
});

test('a voice that throws leaves the mail delivered (not seen · not acked) and the next tick answers it · a folded voice writes no bus item', async () => {
  const { dir, store } = fresh();
  try {
    const d = store.post({ from: 'OP', to: 'COS', kind: 'request', intent: 'decision', body: '결정?' }).id;
    const first = await answerOwnInbox({ address: 'COS', store, l0: 'OP', now: new Date(), voice: async () => { throw new Error('LLM down'); } });
    expect(first).toMatchObject({ read: 1, answered: 0, failed: [d] });
    expect(states(store, d)).toEqual(['posted:ledger', 'delivered:loop-agent']);
    expect(store.explicitAck('COS', d)).toBe(null);
    const second = await answerOwnInbox({ address: 'COS', store, l0: 'OP', now: new Date(),
      voice: async () => ({ reply: '[COS · 예산 초과] 지금은 판단하지 않는다', refs: [], folded: true }),
      bus: (item, space) => { const res = busPost(dir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; } });
    expect(second).toMatchObject({ read: 1, answered: 1, seen: 1, bus: [] });
    expect(states(store, d)).toEqual(['posted:ledger', 'delivered:loop-agent', 'seen:loop-agent']);
    expect(readBus(dir, 'OP')).toEqual([]);
  } finally { store.close(); }
});

test('reverse direction: loop requests a tab, tab replies via reply_to, loop marks the reply seen/acked without ping-pong', async () => {
  const { store } = fresh();
  try {
    const reqId = store.post({ from: 'COS', to: 'TC', kind: 'request', intent: 'request', body: '오늘 착지 병목 하나 확인?' }).id;
    // Tab receives and replies through the exact same mail door (reply_to)
    store.recordReceipt({ messageId: reqId, recipient: 'TC', state: 'delivered', source: 'tui-mail-wake' });
    const tabReplyId = store.post({ from: 'TC', to: 'COS', kind: 'reply', replyTo: reqId, refs: [`msg:${reqId}`], body: `확인 완료 · 근거 msg:${reqId}` }).id;
    store.recordReceipt({ messageId: reqId, recipient: 'TC', state: 'seen', source: 'tui-mail-wake' });
    expect(store.listReplies(reqId).map(m => [m.from, m.replyTo])).toEqual([['TC', reqId]]);
    // Next loop tick marks the inbound reply delivered → seen without spawning a reply-to-reply
    let voiceCalled = false;
    const rep = await answerOwnInbox({ address: 'COS', store, l0: 'OP', now: new Date(), voice: async () => { voiceCalled = true; return { reply: 'nope', refs: [], folded: false }; } });
    expect(voiceCalled).toBe(false);
    expect(rep).toMatchObject({ read: 0, answered: 0, seen: 1, failed: [] });
    expect(states(store, tabReplyId)).toEqual(['posted:ledger', 'delivered:loop-agent', 'seen:loop-agent']);
    expect(store.explicitAck('COS', tabReplyId)).toBe('acked');
    expect(store.listReplies(tabReplyId)).toEqual([]);
  } finally { store.close(); }
});
