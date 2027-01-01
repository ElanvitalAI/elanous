// LOOP-TAB-PARITY · the loop agent's own-inbox door (src/loop-agent/own-inbox.ts) — expectations are independent literals (rule 11).
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { busPost, readBus } from '../op-context-bus/bus.js';
import { answerOwnInbox, busItemFor, mailDigestItemIds, oneLineReply, orderDoneWhen, orderOutcomeOfReply, pendingOwnMail } from './own-inbox.js';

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

test('a retryable request keeps durable retry pending without a delivered receipt or compatibility ack', async () => {
  const { store } = fresh();
  try {
    const id = store.post({ from: 'OP', to: 'DSP', kind: 'question', intent: 'request', needsAck: true, body: 'Repair #59758' }).id;
    const rep = await answerOwnInbox({ address: 'DSP', store, l0: 'OP', now: new Date(),
      voice: async () => ({ reply: 'unused', refs: [], folded: false }),
      door: async () => ({ retry: true, durableRetry: true, reply: '', refs: ['request-cells:retry'] }) });
    expect(rep).toMatchObject({ read: 1, answered: 0, failed: [id] });
    expect(store.db.query('SELECT message_id, recipient FROM msg_inbox_durable_retries').all()).toEqual([{ message_id: id, recipient: 'DSP' }]);
    expect(store.listReceipts({ messageId: id }).map(r => `${r.state}:${r.source}`)).toEqual(['posted:ledger']);
    expect(store.explicitAck('DSP', id)).toBeNull();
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

test('retryable action reply remains pending until the voice succeeds', async () => {
  const { store } = fresh();
  try {
    const id = store.post({ from: 'HAND-11', to: 'COS', kind: 'request', body: 'Please handle this action reply' }).id;
    const base = { address: 'COS', store, l0: 'OP', now: new Date() };
    const first = await answerOwnInbox({ ...base, voice: async () => ({ reply: 'timeout', refs: [], folded: true, retryable: true }) });
    expect(first).toMatchObject({ answered: 0, failed: [id] });
    expect(store.explicitAck('COS', id)).toBeNull();
    expect(pendingOwnMail(store, 'COS', Date.now()).map(m => m.id)).toContain(id);
    const next = await answerOwnInbox({ ...base, voice: async () => ({ reply: 'Handled', refs: [], folded: false }) });
    expect(next.answered).toBe(1);
    expect(store.explicitAck('COS', id)).not.toBeNull();
    expect((await answerOwnInbox({ ...base, voice: async () => { throw new Error('duplicate'); } })).read).toBe(0);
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

test('deadline-only order includes ordered action and due in commitment row, read-only reply stays open, done/blocked closes on time', async () => {
  const { dir, store } = fresh();
  try {
    const now = new Date();
    const deadline = new Date(now.getTime() + 30 * 60_000).toISOString();
    const action1 = '열차 대기 PR 3개 먼저 태워라';
    const action2 = '수리 레인 막힘 해소';
    const id1 = store.post({ from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body: action1 }).id;
    const id2 = store.post({ from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body: action2 }).id;
    expect(orderDoneWhen(store.getMessage(id1)!)).toContain(action1);
    expect(orderDoneWhen(store.getMessage(id1)!)).toContain(deadline);
    const acked: string[] = [];
    const rep = await answerOwnInbox({
      address: 'TRAIN-MANAGER',
      store,
      l0: 'OP',
      now,
      voice: async (m) => ({
        reply: m.id === id1 ? `미확인 · 확인한다 (#${m.id})` : `done: 수리 레인 해소 완료 · verify: lane=clear (#${m.id})`,
        refs: [`mail:${m.id}`],
        folded: false,
      }),
      bus: (item, space) => { const res = busPost(dir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
      busAck: (id) => { acked.push(id); return true; },
    });
    expect(rep.answered).toBe(2);
    const commitments = readBus(dir, 'OP').filter(i => i.type === 'commitment');
    expect(commitments.length).toBe(2);
    const c1 = commitments.find(c => c.refs[0] === `msg:${id1}`)!;
    const c2 = commitments.find(c => c.refs[0] === `msg:${id2}`)!;
    expect(c1.due).toBe(deadline);
    expect(c1.doneWhen).toContain(action1);
    expect(c2.due).toBe(deadline);
    expect(c2.doneWhen).toContain(action2);
    expect(acked).toEqual([c2.id]);
  } finally { store.close(); }
});

test('orderOutcomeOfReply rejects bare done, bare blocked, unverified done, and read-only acks; accepts verified done and reasoned blocked', () => {
  expect(orderOutcomeOfReply('')).toBeNull();
  expect(orderOutcomeOfReply('done')).toBeNull();
  expect(orderOutcomeOfReply('done (#12)')).toBeNull();
  expect(orderOutcomeOfReply('done: PR 3개 병합 완료')).toBeNull();
  expect(orderOutcomeOfReply('done: 확인한다 · verify: ok')).toBeNull();
  expect(orderOutcomeOfReply('미확인 · 확인한다 (#12)')).toBeNull();
  expect(orderOutcomeOfReply('blocked')).toBeNull();
  expect(orderOutcomeOfReply('blocked (#12)')).toBeNull();
  expect(orderOutcomeOfReply('blocked: 확인 중')).toBeNull();
  expect(orderOutcomeOfReply('done: PR 3개 병합 완료 · verify: train-status green (#12)')).toBe('done');
  expect(orderOutcomeOfReply('done: fixed · 근거: bun test pass')).toBe('done');
  expect(orderOutcomeOfReply('blocked: CI 잠금 해제 대기 · verify: lock-owner=OP (#12)')).toBe('blocked');
});
