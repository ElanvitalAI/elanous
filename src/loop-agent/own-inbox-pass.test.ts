// LOOP-TAB-PARITY step 2 — the shared own-inbox pass (src/loop-agent/own-inbox-pass.ts) ⊕ the loop voice line (voice-line.ts).
// Expectations are independent literals (rule 11): no product constant or render function builds an expected value.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { buildFederationLadder, handClosedOn, readHandMail } from '../msg/hand-raise-ladder.js';
import { busPost, readAcks, readBus } from '../op-context-bus/bus.js';
import { answerOwnHands, foldOwnBacklog, ownBusSpaces, runOwnInboxPass, undoBacklogFold } from './own-inbox-pass.js';
import { loopVoiceLine } from './voice-line.js';
import { budget, withTickBudget } from '../kit/tick-clock/index.js';

const root = mkdtempSync(join(tmpdir(), 'own-inbox-pass-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => { const dir = join(root, `u${++n}`); return { dir, store: new MsgStore(join(dir, 'msg', 'messages.db')) }; };
const HOUR = 3_600_000;

test('loopVoiceLine: lines fold to one · an id already named adds nothing · no id → « · 근거 <first ref>» · capped', () => {
  expect(loopVoiceLine('[행정관] 손 3 배정\n칸 A · 칸 B\n', ['dsp:assign:1'])).toBe('[행정관] 손 3 배정 · 칸 A · 칸 B · 근거 dsp:assign:1');
  expect(loopVoiceLine('#4012 착지 뒤 다시 본다', ['k:1'])).toBe('#4012 착지 뒤 다시 본다');
  expect(loopVoiceLine('그냥 한 줄')).toBe('그냥 한 줄');
  expect(loopVoiceLine('가나다라마바사', ['x'], 12)).toBe('가나다라… · 근거 x');
});

test('ownBusSpaces: the member space ⊕ HQ, addressed only (a loop never reads raw CEO words)', () => {
  expect(ownBusSpaces('op')).toEqual([{ space: 'OP', view: 'addressed' }, { space: 'HQ', view: 'addressed' }]);
  expect(ownBusSpaces('HQ')).toEqual([{ space: 'HQ', view: 'addressed' }]);
});

test('fold: past the 6 h window — info and answered = seen · unanswered questions = ONE note per sender, then seen · ✋ and COS-door rows untouched · undo reverses exactly', () => {
  const { dir, store } = fresh();
  try {
    const info = store.post({ from: 'TC', to: 'GUARDIAN', kind: 'info', intent: 'info', body: '호스트 A 부하 내려감' }).id;
    const q1 = store.post({ from: 'BRD', to: 'GUARDIAN', kind: 'question', body: '호스트 B 써도 되나?' }).id;
    const q2 = store.post({ from: 'BRD', to: 'GUARDIAN', kind: 'request', intent: 'request', body: '유료 호스트 꺼 줘' }).id;
    const q3 = store.post({ from: 'UX', to: 'GUARDIAN', kind: 'decision', body: '시험 호스트 고정?' }).id;
    const ans = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'question', body: '오늘 VM 비용?' }).id;
    store.post({ from: 'GUARDIAN', to: 'OP', kind: 'reply', replyTo: ans, body: '오늘 $3 · 근거 msg:' + ans });
    const alias = store.post({ from: 'TC', to: 'SILENCE-WATCH', kind: 'info', intent: 'info', body: '옛 주소 소식' }).id;
    const hand = store.post({ from: 'HAND-05', to: 'GUARDIAN', kind: 'request', refs: ['block:b-1', 'seat:HAND-05', 'reason:RESOURCE'], body: '[✋ NEED HUMAN · HAND-05] 호스트?' }).id;
    const door = store.post({ from: 'HAND-06', to: 'GUARDIAN', kind: 'status', refs: ['door-tier:routine'], body: '진행' }).id;
    const closedHand = store.post({ from: 'HAND-07', to: 'GUARDIAN', kind: 'request', refs: ['block:b-7', 'seat:HAND-07', 'reason:RESOURCE'], body: '[✋ NEED HUMAN · HAND-07] 디스크?' }).id;
    store.post({ from: 'GUARDIAN', to: 'HAND-07', kind: 'reply', replyTo: closedHand, body: '정리했다 — 다시 돌려라' });
    const undoFile = join(dir, 'home', 'inbox-fold.jsonl');
    const now = new Date(Date.now() + 7 * HOUR);
    const r = foldOwnBacklog({ address: 'GUARDIAN', aliases: ['SILENCE-WATCH'], store, now, undoFile, undoCommand: (run) => `eln loop agent guardian inbox undo ${run}` });
    expect(r).toMatchObject({ scanned: 8, info: 2, answered: 1, questions: 3, handsClosed: 1, seen: 7 });
    expect(r.notes.length).toBe(2);
    const notes = r.notes.map(id => store.getMessage(id)!);
    expect(notes.map(m => [m.from, m.to, m.kind]).sort()).toEqual([['GUARDIAN', 'BRD', 'info'], ['GUARDIAN', 'UX', 'info']]);
    const brd = notes.find(m => m.to === 'BRD')!;
    expect(brd.body).toContain(`답하지 못한 질문 2통(#${q1} #${q2})은 6시간 창을 넘겨 닫습니다`);
    expect(brd.body).toContain(`되돌리기 eln loop agent guardian inbox undo ${r.run}`);
    expect(brd.body.includes('\n')).toBe(false);
    for (const [id, who] of [[info, 'GUARDIAN'], [q1, 'GUARDIAN'], [q2, 'GUARDIAN'], [q3, 'GUARDIAN'], [ans, 'GUARDIAN'], [alias, 'SILENCE-WATCH']] as const) {
      expect(store.explicitAck(who, id)).toBe('acked');
      expect(store.listReceipts({ messageId: id }).filter(x => x.recipient === who).map(x => `${x.state}:${x.source}:${x.reason ?? ''}`))
        .toEqual(['posted:ledger:', `delivered:loop-agent:backlog-fold:${r.run}`, `seen:loop-agent:backlog-fold:${r.run}`,
          ...(id === ans ? ['accepted:loop-agent:replied'] : [])]);
    }
    expect(store.explicitAck('GUARDIAN', hand)).toBe(null); // an open ✋ stays the ladder's
    expect(store.explicitAck('GUARDIAN', closedHand)).toBe('acked'); // a closed one is history
    expect(store.explicitAck('GUARDIAN', door)).toBe(null);
    const ledger = readFileSync(undoFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { run: string; seen: number });
    expect(ledger.map(l => [l.run, l.seen])).toEqual([[r.run, 7]]);
    // a second tick folds nothing more (only the open ✋ is still scanned — the ladder's)
    expect(foldOwnBacklog({ address: 'GUARDIAN', aliases: ['SILENCE-WATCH'], store, now })).toMatchObject({ scanned: 1, seen: 0, handsClosed: 0 });
    // undo: exactly the fold's rows go · the notes stay
    const u = undoBacklogFold(store, r.run);
    expect(u).toEqual({ receipts: 14, acks: 5, notes: r.notes.slice().sort((a, b) => a - b) });
    // Undo leaves the two independently answered orders acknowledged.
    expect(store.explicitAck('GUARDIAN', ans)).toBe('acked');
    expect(store.explicitAck('GUARDIAN', closedHand)).toBe('acked');
    expect(store.explicitAck('GUARDIAN', info)).toBe(null);
    expect(store.listReceipts({ messageId: q1 }).map(x => x.state)).toEqual(['posted']);
  } finally { store.close(); }
});

test('✋ to a loop agent: ONE outcome in the tick — a voiced answer resolves it (owner = the blocked seat · 30 min) · a folded voice escalates it up with 판단 ⊕ 추천', async () => {
  const { store } = fresh();
  try {
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'GUARDIAN', 'HAND-05', 'HAND-06'] }] });
    const now = new Date();
    const a = store.post({ from: 'HAND-05', to: 'GUARDIAN', kind: 'request', intent: 'decision', refs: ['block:b-5', 'seat:HAND-05', 'reason:RESOURCE'], body: '[✋ NEED HUMAN · HAND-05] 시험 호스트가 없다' }).id;
    const b = store.post({ from: 'HAND-06', to: 'GUARDIAN', kind: 'request', intent: 'decision', refs: ['block:b-6', 'seat:HAND-06', 'reason:HUMAN_DECISION'], body: '[✋ NEED HUMAN · HAND-06] 유료 VM 켤까' }).id;
    const voiced: string[] = [];
    const r = await answerOwnHands({ address: 'GUARDIAN', store, now, ladder: { ladder, now: () => now.getTime(), raiseDecision: () => {} },
      voice: async (m) => { voiced.push(`${m.channel}:${m.from}`); return Number(m.id) === a ? { reply: '호스트 B 가 비었다 — 거기서 돌린다', refs: [], folded: false } : { reply: '[수호자 · 예산] 돈 드는 일은 내 권한 밖', refs: [], folded: true }; } });
    expect(voiced).toEqual(['hand:HAND-05', 'hand:HAND-06']);
    expect(r).toEqual({ open: 2, resolved: [a], escalated: [b], failed: [] });
    expect(handClosedOn(store, readHandMail(store, a)!)).toBe('resolved');
    expect(handClosedOn(store, readHandMail(store, b)!)).toBe('escalated');
    const out = store.listReplies(a).filter(m => m.from === 'GUARDIAN');
    expect(out.length).toBe(1);
    expect(out[0]!.body).toContain('[GUARDIAN · 1차 응답] 호스트 B 가 비었다 — 거기서 돌린다');
    expect(out[0]!.refs).toContain('hand-owner:HAND-05');
    const up = store.db.query(`SELECT recipient, body FROM msg_messages WHERE sender = 'GUARDIAN' AND refs_json LIKE ?`).all(`%hand-escalated-from:${b}%`) as Array<{ recipient: string; body: string }>;
    expect(up.map(x => x.recipient)).toEqual(['OP']);
    expect(up[0]!.body).toContain('[GUARDIAN · 1차 응답] 판단: [수호자 · 예산] 돈 드는 일은 내 권한 밖 · 추천: 위 칸이 결정 — 막힌 자리 HAND-06 · 사유 HUMAN_DECISION');
    // the next tick owes nothing
    const again = await answerOwnHands({ address: 'GUARDIAN', store, now, ladder: { ladder, now: () => now.getTime(), raiseDecision: () => {} }, voice: async () => { throw new Error('not called'); } });
    expect(again).toEqual({ open: 0, resolved: [], escalated: [], failed: [] });
  } finally { store.close(); }
});

test('the pass reads the bus like a tab: an item addressed to the agent rides the voice turn as context · the cursor is acked · the next pass reads nothing new', async () => {
  const { dir, store } = fresh();
  try {
    const h = busPost(dir, { type: 'handoff', from: 'OP', owner: 'TRAIN-MANAGER', body: '핫파일 차선 #40950 뒤로', refs: ['seat:TRAIN-MANAGER'] }, { space: 'OP' });
    busPost(dir, { type: 'status', from: 'TC', body: 'TC 진행' }, { space: 'HQ' });
    const q = store.post({ from: 'TC', to: 'TRAIN-MANAGER', kind: 'question', body: '다음 착지 순서?' }).id;
    const bodies: string[] = [];
    const r = await runOwnInboxPass({ address: 'TRAIN-MANAGER', l0: 'OP', space: 'OP', store, stateRoot: dir, now: new Date(),
      voice: async (m) => { bodies.push(m.body); return { reply: `#${q} 다음은 #40950`, refs: [], folded: false, model: 'test/brain' }; }, // ELAN-CONTEXT-RECEPTOR: a named model = the digest was thought over
      bus: (item, space) => { const p = busPost(dir, item, { space }); return p.kind === 'posted' ? p.entry.id : p.id; } }); // ⊕ the «맥락 수용» status goes back on the bus
    expect(r).toMatchObject({ read: 1, answered: 1, seen: 1, busRead: 2 });
    expect(r.busAcked.sort()).toEqual(['HQ', 'OP']);
    expect(bodies.length).toBe(1);
    expect(bodies[0]!.startsWith('다음 착지 순서?\n\n<op_context_bus space="OP" seat="TRAIN-MANAGER"')).toBe(true);
    expect(bodies[0]!).toContain('핫파일 차선 #40950 뒤로');
    expect(readAcks(dir, 'OP').map(x => [x.id, x.by])).toEqual([[h.kind === 'posted' ? h.entry.id : '?', 'TRAIN-MANAGER']]);
    expect(readAcks(dir, 'HQ').map(x => x.by)).toEqual(['TRAIN-MANAGER']);
    const again = await runOwnInboxPass({ address: 'TRAIN-MANAGER', l0: 'OP', space: 'OP', store, stateRoot: dir, now: new Date(), voice: async () => { throw new Error('not called'); } });
    // the only new bus row is its own «맥락 수용» status (refs bus:<handoff>) — read and acked, no voice turn, no second receptor
    expect(again).toMatchObject({ read: 0, busRead: 1, busAcked: ['OP'] });
    expect(again?.receptor).toBeUndefined();
    expect(readBus(dir, 'OP').filter(i => i.type === 'status' && i.from === 'TRAIN-MANAGER').map(i => i.refs)).toEqual([[`bus:${h.kind === 'posted' ? h.entry.id : '?'}`]]);
  } finally { store.close(); }
});

test('a slow 500-mail fold leaves unread rows for the next tick', async () => {
  const { store } = fresh();
  try {
    const ids = Array.from({ length: 500 }, (_, i) =>
      store.post({ from: 'TC', to: 'GUARDIAN', kind: 'info', body: `old mail ${i}` }).id);
    const now = new Date(Date.now() + 7 * HOUR);
    let clock = 0;
    const recordReceipt = store.recordReceipt.bind(store);
    store.recordReceipt = input => {
      if (input.state === 'seen') clock += 1000;
      return recordReceipt(input);
    };
    const first = withTickBudget(budget('wall', { wall: 5 }, { clock: () => clock }),
      () => foldOwnBacklog({ address: 'GUARDIAN', store, now }));
    expect({ clock, seen: first.seen }).toEqual({ clock: 5000, seen: 5 });
    expect(store.explicitAck('GUARDIAN', ids[5]!)).toBeNull();
    const next = withTickBudget(budget('wall', { wall: 5 }, { clock: () => clock }),
      () => foldOwnBacklog({ address: 'GUARDIAN', store, now }));
    expect(next.seen).toBe(5);
    expect(store.explicitAck('GUARDIAN', ids[5]!)).toBe('acked');
  } finally { store.close(); }
});

test('slow classification commits a prefix and resumes older mail across ticks', async () => {
  const { dir, store } = fresh();
  try {
    const now = new Date(Date.now() + 7 * HOUR);
    const ids = Array.from({ length: 60 }, (_, i) => store.post({
      from: 'TC', to: 'JUD-B', kind: 'info', body: `Fixture ${i}`, ...(i === 59 ? { refs: ['crown'] } : {}),
    }).id);
    let ms = 0;
    const classified: number[] = [];
    const getMessage = store.getMessage.bind(store);
    store.getMessage = id => {
      classified.push(id);
      ms += 600;
      return getMessage(id);
    };
    const tick = () => {
      ms = 0;
      classified.length = 0;
      return withTickBudget(budget('mail', { mail: 5 }, { clock: () => ms }), () =>
        runOwnInboxPass({ store, stateRoot: dir, now, address: 'JUD-B', l0: 'OP',
          max: 0, disposeLedgerFile: join(dir, 'disposition.jsonl'), voice: async () => ({ reply: 'fixture', refs: [], folded: false }) }));
    };
    const first = await tick();
    const firstClassified = classified.slice();
    const second = await tick();
    expect(first.disposition?.entry?.disposed.infoAuto).toBeGreaterThan(0);
    expect(second.disposition?.entry?.disposed.infoAuto).toBeGreaterThan(0);
    expect(classified[0]).toBeLessThan(firstClassified[0]!);
    expect(first.disposition?.cursor).toBeLessThan(ids.at(-1)!);
    expect(store.explicitAck('JUD-B', ids.at(-2)!)).toBe('acked');
    expect(store.explicitAck('JUD-B', ids.at(-1)!)).toBeNull();
  } finally { store.close(); }
});
