// E4 sim · GUARDIAN-MAIL-NO-REPLY (대표 12-19 09:1x «수호자 메시지 무응답 원인도 수리»).
// 핵심 행동: a reply-duty request (request-shaped · from OP/DIRECTOR/CROWN) is answered by the guardian's own-inbox pass in the SAME tick
// even when old 대표-quoting bulletins fill the box; past the answer window it gets ONE «못 함 + 이유» reply; old 대표-quote bulletins fold.
// Live RCA (12-19): 80 old mails whose bodies quoted 대표 counted as «crown», were never folded, and ate the whole unread cap
// (requestBudget = 50 − 80 = 0) — OP #435613 #435787 #435847 #435851 were each cap-folded (receipt reason
// backlog-dispose:…:fold-cap-overflow, seen, no reply) within minutes of arriving, before the answer door ran.
// Real entry point: runOwnInboxPass (the pass `eln loop guardian pulse` runs via guardianOwnInbox → liveOwnInboxPass) on a real
// SQLite MsgStore. Fakes at the boundary only: the voice (LLM port) and the store's post port (write failure injection).
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { readDispositionLedger, unackedInboxCount } from './own-inbox.js';
import { runOwnInboxPass } from './own-inbox-pass.js';
import type { VoiceMessage } from './runtime.js';

const root = mkdtempSync(join(tmpdir(), 'guardian-mail-reply-sim-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let seq = 0;
const fresh = () => {
  const dir = join(root, `u${++seq}`);
  mkdirSync(join(dir, 'msg'), { recursive: true });
  return { dir, store: new MsgStore(join(dir, 'msg', 'messages.db')) };
};
const HOUR = 3_600_000;
const ADDR = 'GUARDIAN';
const ALIASES = ['RES', 'RES-INFRA'];

function scene(store: MsgStore, dir: string) {
  const setCreated = (id: number, ms: number) => store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(new Date(ms).toISOString(), id);
  const voiced: number[] = [];
  const voice = async (m: VoiceMessage) => { voiced.push(Number(m.id)); return { reply: `받음 · 행동: pregate room 5 로 올림 · 결과: room 5`, refs: [], folded: false, model: 'sim-llm' }; };
  const pass = (now: Date) => runOwnInboxPass({ address: ADDR, aliases: ALIASES, l0: 'OP', store, stateRoot: dir, now, voice,
    disposeLedgerFile: join(dir, 'guardian', 'backlog-disposition.jsonl'), undoFile: join(dir, 'guardian', 'inbox-fold.jsonl') });
  const repliesTo = (id: number) => (store.db.query('SELECT id, body FROM msg_messages WHERE reply_to = ? AND sender = ?').all(id, ADDR) as Array<{ id: number; body: string }>);
  const fromGuardian = () => (store.db.query('SELECT COUNT(*) AS n FROM msg_messages WHERE sender = ?').get(ADDR) as { n: number }).n;
  const acked = (id: number) => !!store.db.query('SELECT 1 FROM msg_message_acks WHERE message_id = ?').get(id);
  return { setCreated, voiced, pass, repliesTo, fromGuardian, acked };
}

test('old \u{1F451} bulletins ×100 + one fresh OP request → the request is answered the same tick · bulletins fold · rerun posts 0 duplicates', async () => {
  const { dir, store } = fresh();
  try {
    const s = scene(store, dir);
    const now = new Date();
    const bulletins: number[] = [];
    for (let i = 0; i < 100; i++) {
      const id = store.post({ from: 'OP', to: i % 3 === 0 ? 'RES' : ADDR, kind: 'announce', intent: 'info',
        body: `[OP 공보 · \u{1F451} #${278000 + i}] 정기 보고는 매시 :00 4줄 — 판 ${i}` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - (10 * 24 + i) * HOUR);
      bulletins.push(id);
    }
    const request = store.post({ from: 'OP', to: ADDR, kind: 'request', intent: 'request', needsAck: true,
      deadlineAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
      body: '[OP 감사 · 기한 30분] pregate room 을 5 이상으로 · 결과 한 줄' }, { dedupe: false }).id;
    expect(unackedInboxCount(store, [ADDR, ...ALIASES])).toBe(101);

    const r1 = await s.pass(now);
    // the request: one reply (받음·행동·결과 · 근거) in the same tick, then seen
    expect(s.voiced).toContain(request);
    const rep = s.repliesTo(request);
    expect(rep).toHaveLength(1);
    expect(rep[0]!.body).toContain('결과');
    expect(rep[0]!.body).toContain(`msg:${request}`);
    expect(s.acked(request)).toBe(true);
    // the bulletins: folded (crown-quote) with a ledger row · nothing left unread
    const ledger = readDispositionLedger(join(dir, 'guardian', 'backlog-disposition.jsonl'));
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.disposed.crownQuote).toBe(100);
    expect(ledger[0]!.disposed.capOverflow).toBe(0);
    expect(ledger[0]!.kept.replyDuty).toBe(1);
    expect(bulletins.every(s.acked)).toBe(true);
    expect(unackedInboxCount(store, [ADDR, ...ALIASES])).toBe(0);
    expect(r1.answered).toBe(1);

    // rerun ×2: no duplicate reply, no new mail from the guardian
    const before = s.fromGuardian();
    await s.pass(new Date(now.getTime() + 60_000));
    await s.pass(new Date(now.getTime() + 120_000));
    expect(s.fromGuardian()).toBe(before);
    expect(s.repliesTo(request)).toHaveLength(1);
  } finally { store.close(); }
});

test('cap full of real crown mail never cap-folds a fresh OP request (the 12-19 failure shape)', async () => {
  const { dir, store } = fresh();
  try {
    const s = scene(store, dir);
    const now = new Date();
    for (let i = 0; i < 80; i++) {
      const id = store.post({ from: 'OP', to: ADDR, kind: 'decision', intent: 'decision', crownDirective: `CEO 12-${i}`, body: `대표 지시 원문 ${i}` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - 9 * 24 * HOUR);
    }
    const request = store.post({ from: 'OP', to: ADDR, kind: 'request', intent: 'request', needsAck: true,
      deadlineAt: new Date(now.getTime() - 5 * 60_000).toISOString(), // deadline already past — still the door's inside the window
      body: '[OP · 기한 지남] 부하 원인 상위 3 관측 · 결과 한 줄' }, { dedupe: false }).id;
    const tcAsk = store.post({ from: 'TC', to: ADDR, kind: 'request', intent: 'request', body: '[TC 처방] 호스트 room 확인' }, { dedupe: false }).id;

    await s.pass(now);
    expect(s.repliesTo(request)).toHaveLength(1);
    expect(s.repliesTo(tcAsk)).toHaveLength(1);
    const ledger = readDispositionLedger(join(dir, 'guardian', 'backlog-disposition.jsonl'));
    // the disposition ran (81 > cap 50) and folded nothing live: crown kept, no cap-overflow, no expired request
    for (const e of ledger) { expect(e.disposed.capOverflow).toBe(0); expect(e.disposed.expired).toBe(0); }
    // real crown is never touched: no reply, still unread
    expect(unackedInboxCount(store, [ADDR])).toBe(80);
  } finally { store.close(); }
});

test('past the window: ONE «못 함 + 이유» reply per OP request (bounded per run) · a reply write failure retries exactly once next tick', async () => {
  const { dir, store } = fresh();
  try {
    const s = scene(store, dir);
    const now = new Date();
    // 60 old 대표-quote bulletins push the box over the cap (disposition path) · 25 old OP asks past the 6 h window
    for (let i = 0; i < 60; i++) {
      const id = store.post({ from: 'OP', to: ADDR, kind: 'bulletin', intent: 'info', body: `[연방 공보 \u{1F451}] ${i}` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - 48 * HOUR);
    }
    const asks: number[] = [];
    for (let i = 0; i < 25; i++) {
      const id = store.post({ from: 'OP', to: ADDR, kind: 'coord', intent: 'request', body: `[OP · 공급 확대 · \u{1F451} 상시 승인] 스팟 ${i}대 배치` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - (7 * HOUR + i * 20 * 60_000)); // 7 h … 15 h: past the answer window, inside OP's 미회신 watch (24 h)
      asks.push(id);
    }
    // port failure: during tick 1 every «못 함» write for the first ask it meets throws (both the disposition and the fold step)
    const realPost = store.post.bind(store);
    let tick1 = true;
    let failedId = 0;
    (store as { post: MsgStore['post'] }).post = ((m, o) => {
      if (tick1 && m.kind === 'reply' && m.body.includes('· 못 함]') && (!failedId || m.replyTo === failedId)) { failedId = m.replyTo ?? 0; throw new Error('post port down'); }
      return realPost(m, o);
    }) as MsgStore['post'];

    await s.pass(now);
    tick1 = false;
    const replied1 = asks.filter(id => s.repliesTo(id).length === 1);
    expect(failedId).toBeGreaterThan(0);
    expect(s.acked(failedId)).toBe(false); // failed write → not seen
    expect(replied1.length).toBeGreaterThanOrEqual(19); // ≤ 20 per disposition run (one failed) · the fold step may answer more past-window asks
    expect(replied1).not.toContain(failedId);
    const one = s.repliesTo(replied1[0]!)[0]!.body;
    expect(one).toContain('못 함');
    expect(one).toContain('이유');

    await s.pass(new Date(now.getTime() + 60_000));
    await s.pass(new Date(now.getTime() + 120_000));
    for (const id of asks) { expect(s.repliesTo(id)).toHaveLength(1); expect(s.acked(id)).toBe(true); }
    expect(s.repliesTo(failedId)).toHaveLength(1);
    expect(s.voiced).toHaveLength(0); // past the window = no LLM turn
  } finally { store.close(); }
});

test('small box (fold path · no disposition): an old OP ask gets its own «못 함» reply, not only a bundled note', async () => {
  const { dir, store } = fresh();
  try {
    const s = scene(store, dir);
    const now = new Date();
    const ask = store.post({ from: 'OP', to: ADDR, kind: 'request', intent: 'request', needsAck: true, body: '[OP] 어제 요청' }, { dedupe: false }).id;
    s.setCreated(ask, now.getTime() - 8 * HOUR);
    const r = await s.pass(now);
    expect(r.disposition).toBeUndefined();
    expect(s.repliesTo(ask)).toHaveLength(1);
    expect(s.repliesTo(ask)[0]!.body).toContain('못 함');
    expect(s.acked(ask)).toBe(true);
    await s.pass(new Date(now.getTime() + 60_000));
    expect(s.repliesTo(ask)).toHaveLength(1);
  } finally { store.close(); }
});

test('r1 must 1 — ONE per-mail «못 함» budget per pass: 25 past-window asks → ≤ 20 individual replies in the first pass (disposition ⊕ fold)', async () => {
  const { dir, store } = fresh();
  try {
    const s = scene(store, dir);
    const now = new Date();
    for (let i = 0; i < 60; i++) {
      const id = store.post({ from: 'OP', to: ADDR, kind: 'bulletin', intent: 'info', body: `[연방 공보 \u{1F451}] ${i}` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - 48 * HOUR);
    }
    const asks: number[] = [];
    for (let i = 0; i < 25; i++) {
      const id = store.post({ from: 'OP', to: ADDR, kind: 'coord', intent: 'request', body: `[OP] 스팟 ${i}대 배치` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - (7 * HOUR + i * 20 * 60_000));
      asks.push(id);
    }
    const unableSent = () => (store.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE sender = ? AND recipient = 'OP' AND body LIKE '%· 못 함]%'").get(ADDR) as { n: number }).n;
    await s.pass(now);
    expect(unableSent()).toBe(20);
    await s.pass(new Date(now.getTime() + 60_000));
    expect(unableSent()).toBe(25);
    for (const id of asks) expect(s.repliesTo(id)).toHaveLength(1);
  } finally { store.close(); }
});

test('months-old OP asks → per-mail «못 함» (no bundle) · ≤ 20 per pass · reruns post 0 duplicates', async () => {
  const { dir, store } = fresh();
  try {
    const s = scene(store, dir);
    const now = new Date();
    const asks: number[] = [];
    for (let i = 0; i < 45; i++) {
      const id = store.post({ from: 'OP', to: i % 2 ? 'RES' : ADDR, kind: 'decision', intent: 'decision', body: `[OP · \u{1F451} «골든 이미지»] 둘 중 빠른 쪽 ${i}` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - (30 + i) * 24 * HOUR);
      asks.push(id);
    }
    const toOp = () => (store.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE sender = ? AND recipient = 'OP'").get(ADDR) as { n: number }).n;
    await s.pass(now);
    expect(toOp()).toBe(20);
    for (let k = 1; k <= 4; k++) await s.pass(new Date(now.getTime() + k * 60_000));
    expect(toOp()).toBe(45);
    for (const id of asks) { expect(s.repliesTo(id)).toHaveLength(1); expect(s.acked(id)).toBe(true); }
  } finally { store.close(); }
});

test('r1c — per-mail «못 함» is idempotent by reply_to (answered): partial seen failure → rerun posts 0 · 25 h later rerun posts 0', async () => {
  const { dir, store } = fresh();
  try {
    const s = scene(store, dir);
    const now = new Date();
    const asks: number[] = [];
    // 60 old 대표 bulletins push the box over the cap (disposition path) · 12 past-window OP asks (one per-mail «못 함» each)
    for (let i = 0; i < 60; i++) {
      const id = store.post({ from: 'OP', to: ADDR, kind: 'bulletin', intent: 'info', body: `[연방 공보 \u{1F451}] ${i}` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - 48 * HOUR);
    }
    for (let i = 0; i < 12; i++) {
      const id = store.post({ from: 'OP', to: ADDR, kind: 'request', intent: 'request', body: `[OP] 옛 요청 ${i}` }, { dedupe: false }).id;
      s.setCreated(id, now.getTime() - (8 + i) * HOUR);
      asks.push(id);
    }
    // ports: count every post GUARDIAN → OP · the seen receipt for 5 asks fails (after their reply was written) until the port recovers
    const failing = new Set(asks.slice(0, 5));
    const realPost = store.post.bind(store);
    const realReceipt = store.recordReceipt.bind(store);
    let posts = 0;
    let seenPortDown = true;
    (store as { post: MsgStore['post'] }).post = ((m, o) => { if (m.from === ADDR && m.to === 'OP') posts += 1; return realPost(m, o); }) as MsgStore['post'];
    (store as { recordReceipt: MsgStore['recordReceipt'] }).recordReceipt = ((r) => {
      if (seenPortDown && r.state === 'seen' && failing.has(r.messageId)) throw new Error('receipt port down');
      return realReceipt(r);
    }) as MsgStore['recordReceipt'];
    const unread = () => asks.filter(id => !s.acked(id)).length;

    await s.pass(now);
    const afterTick1 = posts;
    expect(afterTick1).toBe(12); // one «못 함» per ask
    expect(asks.filter(id => !s.acked(id)).sort()).toEqual([...failing].sort()); // the 5 stay unread
    const log: string[] = [`tick1 posts=${afterTick1} unread=${unread()}`];

    // rerun while the seen port is still down: the 5 are answered (reply_to exists) → 0 posts, still unread
    await s.pass(new Date(now.getTime() + 60_000));
    log.push(`tick2(+1m · seen port down) newPosts=${posts - afterTick1} unread=${unread()}`);
    expect(posts).toBe(afterTick1);
    expect(unread()).toBe(5);

    // 25 h later the port recovers: still 0 posts (answered has no time window) · only the 5 are marked seen
    seenPortDown = false;
    await s.pass(new Date(now.getTime() + 25 * HOUR));
    log.push(`tick3(+25h · port up) newPosts=${posts - afterTick1} unread=${unread()}`);
    expect(posts).toBe(afterTick1);
    for (const id of asks) expect(s.repliesTo(id)).toHaveLength(1);
    expect(unread()).toBe(0);
    console.log(`[r1c-scene] ${log.join(' · ')}`);
  } finally { store.close(); }
});
