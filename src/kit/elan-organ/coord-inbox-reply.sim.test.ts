// COORD-INBOX-REPLY (12-19 live) — an OP ask to a coordinator organ gets its linked answer, and the COS «미회신» watch sees it.
// Real entry points: intakeOrganMail (the organ tick's mail intake) · overdueAsks (the COS tick's «미회신» query) · a real SQLite
// MsgStore with the shipped COS door table (a reply addressed to OP is rerouted to COS with forwarded-from:OP, as live).
// Fakes only at the boundary: the fleet-goal door (a cell id or a refusal) and one injected reply-write failure.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, type MessageEnvelope } from '../../msg/msg-store.js';
import { appendOnce } from '../../msg/append-once.js';
import { readCosDoorPolicy } from '../mail-door/cos-door.js';
import { overdueAsks, readPrescriptionMailPolicy } from '../mail-door/prescription-mail.js';
import { intakeOrganMail, liveOrganMail, mailPolicy, organMailOf, organReplyKey, replyDutySenders, type OrganMailPort } from './coordinator-mail.js';
import { loadOrgans, type OrganSpec } from './spec.js';

const MIN = 60_000; // 출처: #48205 — one minute in ms (unit conversion, not a bound)
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world(start: Date) {
  const root = mkdtempSync(join(tmpdir(), 'coord-inbox-reply-')); dirs.push(root);
  const path = join(root, 'msg.db');
  const policy = readCosDoorPolicy();
  if (!policy) throw new Error('cos-door policy unreadable');
  let clock = start;
  const store = new MsgStore(path, { now: () => clock, addressBook: null, cosDoor: { policy, stewardAgeMs: () => 0 }, batonDir: null, incidentStateRoot: null });
  let failNextReply = false; let crashAfterReply = false;
  const filed: string[] = [];
  const port: OrganMailPort = {
    // the intake asks for the whole box · the store refuses a page over 1,000 and the live port reads page after page (this box holds a few letters)
    unread: (address, max) => store.listByRecipient(address, 0, Math.min(max, 1000)).map(organMailOf),
    reply: (to, from, body, replyTo) => {
      if (failNextReply) { failNextReply = false; throw new Error('injected reply write failure'); }
      // the live port's write (liveOrganMail.reply): one answer per (organ, mail) under its provenance key
      appendOnce(store, organReplyKey(from, replyTo), () => ({ from, to, kind: 'reply', body, replyTo } as MessageEnvelope));
      if (crashAfterReply) { crashAfterReply = false; throw new Error('injected crash after the answer was stored'); }
    },
    ack: (address, id) => { store.recordReceipt({ messageId: id, recipient: address, state: 'seen', source: 'loop-agent' }); store.ackMessage(address, id, 'acked'); },
    // as the live port: one letter per key (mail nobody knows the cause of is marked read only after its owner was told)
    notify: (to, from, body, key) => appendOnce(store, key, () => ({ from, to, body, intent: 'request', refs: [key] } as MessageEnvelope)).fresh,
    fileGoal: (cell) => { filed.push(cell); return cell; },
  };
  const ask = (from: string, to: string, body: string) => store.post({ from, to, kind: 'request', intent: 'request', needsAck: true,
    deadlineAt: new Date(clock.getTime() + 30 * MIN).toISOString(), body } as Parameters<typeof store.post>[0], { dedupe: false });
  const replies = (id: number) => { const db = new Database(path, { readonly: true }); try { return db.query('SELECT sender, recipient, refs_json, body FROM msg_messages WHERE reply_to = ?').all(id) as Array<{ sender: string; recipient: string; refs_json: string | null; body: string }>; } finally { db.close(); } };
  const overdue = (now: Date) => { const db = new Database(path, { readonly: true }); try { return overdueAsks(db, readPrescriptionMailPolicy()!, now); } finally { db.close(); } };
  return { root, store, port, ask, replies, overdue, filed, failReply: () => { failNextReply = true; }, crashAfterReply: () => { crashAfterReply = true; }, tick: (d: Date) => { clock = d; } };
}

const tc = (): OrganSpec => { const s = loadOrgans().find(o => o.name === 'tc')?.spec; if (!s) throw new Error('tc organ spec'); return s; };

describe('COORD-INBOX-REPLY — every OP ask to a coordinator organ is answered and the «미회신» watch counts it', () => {
  test('policy: OP is a reply-duty sender (overdue.watch_senders) · the per-peer receipt cap is below a busy hour of OP asks', () => {
    expect(replyDutySenders()?.has('OP')).toBe(true);
    expect(mailPolicy().route.receiptPerPeer.max).toBeLessThan(4); // 출처: #48205 — the scene sends 4 OP asks in one window; the cap must sit below that to prove the bypass
  });

  test('OP → TC 4 asks in one window → 4 linked answers (cap bypassed) · rerun = 0 new answers · no «미회신» after the deadline', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const ids = [1, 2, 3, 4].map(i => w.ask('OP', 'TC', `[OP · 오더 ${i}] 착지 감사 · 결과 한 줄`).id);
    const r1 = intakeOrganMail(tc(), 'tc-super-agent', w.root, start, w.port);
    expect(r1.read).toBe(4);
    for (const id of ids) {
      const got = w.replies(id);
      expect(got.length).toBe(1);
      // the live shape: the COS door reroutes the answer to the steward's box and marks it forwarded-from:OP
      expect(got[0]!.recipient === 'OP' || (got[0]!.refs_json ?? '').includes('"forwarded-from:OP"')).toBe(true);
    }
    const r2 = intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 10 * MIN), w.port);
    expect(r2.read).toBe(0);
    for (const id of ids) expect(w.replies(id).length).toBe(1);
    expect(w.overdue(new Date(start.getTime() + 60 * MIN)).filter(a => ids.includes(a.id))).toEqual([]);
  });

  test('a peer without a reply duty keeps the per-peer cap (receipt ping-pong guard)', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const ids = [1, 2, 3, 4].map(i => w.ask('HAND-01', 'TC', `[HAND-01] 질문 ${i}`).id);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, start, w.port);
    expect(ids.map(id => w.replies(id).length).reduce((a, b) => a + b, 0)).toBe(mailPolicy().route.receiptPerPeer.max);
  });

  test('no door / no brain → the answer still goes out («행동 없음: 이유») and is linked', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const { fileGoal: _drop, ...bare } = w.port;
    const id = w.ask('OP', 'TC', '[OP · 오더] 몸 없는 문').id;
    intakeOrganMail(tc(), 'tc-super-agent', w.root, start, bare);
    const got = w.replies(id);
    expect(got.length).toBe(1);
    expect(got[0]!.body).toContain('행동 없음:');
    expect(w.overdue(new Date(start.getTime() + 60 * MIN)).map(a => a.id)).not.toContain(id);
  });

  test('TC-TICK-FILES-A-CELL-ONCE: with the filing time spent the mail stays unread without a row or an answer, and the next tick files it', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const id = w.ask('OP', 'TC', '[사건 landing-audit-door:pregate-head:review-must-open · P1] 느린 등록 뒤에 온 요청').id; let room = false;
    const run = (min: number) => intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + min * MIN), { ...w.port, fileRoom: () => room });
    const spent = run(0);
    expect([spent.read, spent.rows, w.filed, w.replies(id)]).toEqual([0, [], [], []]);
    room = true;
    expect([run(10).read, w.filed.length, w.replies(id).length]).toEqual([1, 1, 1]);
    expect(run(20).read).toBe(0);
  });

  test('a failed answer write leaves the mail unread → the next tick answers exactly once', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const id = w.ask('OP', 'TC', '[OP · 오더] 쓰기 실패 재시도').id;
    w.failReply();
    intakeOrganMail(tc(), 'tc-super-agent', w.root, start, w.port);
    expect(w.replies(id).length).toBe(0);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 10 * MIN), w.port);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 20 * MIN), w.port);
    expect(w.replies(id).length).toBe(1);
  });

  test('a crash after the answer was stored (before the ledger line) → the next tick finds it · still exactly one answer', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const id = w.ask('OP', 'TC', '[OP · 오더] 저장 직후 중단').id;
    w.crashAfterReply();
    intakeOrganMail(tc(), 'tc-super-agent', w.root, start, w.port);
    expect(w.replies(id).length).toBe(1);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 10 * MIN), w.port);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 20 * MIN), w.port);
    expect(w.replies(id).length).toBe(1);
  });

  test('the LIVE port (liveOrganMail.reply) · crash after the answer is stored → next tick re-sends nothing · exactly one answer', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const id = w.ask('OP', 'TC', '[OP · 오더] live 포트 저장 직후 중단').id;
    w.store.close();
    const path = join(w.root, 'msg.db');
    const live = liveOrganMail(path);
    let crash = true;
    // only the boundary is wrapped: the real live reply writes, then the process «dies» before the ledger's receipt line
    const port: OrganMailPort = { ...live, fileGoal: cell => cell,
      reply: (to, from, body, replyTo) => { live.reply(to, from, body, replyTo); if (crash) { crash = false; throw new Error('injected crash after the answer was stored'); } } };
    intakeOrganMail(tc(), 'tc-super-agent', w.root, start, port);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 10 * MIN), port);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 20 * MIN), port);
    const db = new Database(path, { readonly: true });
    try { expect((db.query('SELECT COUNT(*) AS n FROM msg_messages WHERE reply_to = ?').get(id) as { n: number }).n).toBe(1); } finally { db.close(); }
  });

  test('an OP ask past the intake window still gets its one answer («행동 없음: 창 지남») · a peer without the duty does not', () => {
    const old = new Date('2026-12-17T03:00:00.000Z');
    const w = world(old);
    const id = w.ask('OP', 'TC', '[OP · 오더] 이틀 묵은 요청').id;
    const hand = w.ask('HAND-01', 'TC', '[HAND-01] 이틀 묵은 질문').id;
    const now = new Date(old.getTime() + (mailPolicy().maxAgeMin + 60) * MIN);
    w.tick(now);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, now, w.port);
    const got = w.replies(id);
    expect(got.length).toBe(1);
    expect(got[0]!.body).toContain('행동 없음:');
    expect(w.replies(hand).length).toBe(0);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(now.getTime() + 10 * MIN), w.port);
    expect(w.replies(id).length).toBe(1);
  });

  test('r3: an answer the ledger holds (old reply path · crash before the ack) → the mail goes stale → no second answer', () => {
    const old = new Date('2026-12-17T03:00:00.000Z');
    const w = world(old);
    const id = w.ask('OP', 'TC', '[OP · 오더] 회신 뒤 ack 전 중단').id;
    // the previous implementation's write: a plain reply (no organ-reply key) · then the process dies before the ack
    const before: OrganMailPort = { ...w.port,
      reply: (to, from, body, replyTo) => { w.store.post({ from, to, kind: 'reply', body, replyTo } as Parameters<typeof w.store.post>[0], { dedupe: false }); },
      ack: () => { throw new Error('injected crash before the ack'); } };
    intakeOrganMail(tc(), 'tc-super-agent', w.root, old, before);
    expect(w.replies(id).length).toBe(1);
    const now = new Date(old.getTime() + (mailPolicy().maxAgeMin + 60) * MIN);
    w.tick(now);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, now, w.port);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(now.getTime() + 10 * MIN), w.port);
    expect(w.replies(id).length).toBe(1);
  });

  test('r3: the duty list unreadable → OP asks over the cap stay unread (no silent ack) → readable again → each answered exactly once', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const ids = [1, 2, 3, 4].map(i => w.ask('OP', 'TC', `[OP · 오더 ${i}] 정책 못 읽음`).id);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, start, w.port, mailPolicy(), undefined, () => null);
    const answeredNow = ids.filter(id => w.replies(id).length === 1).length;
    expect(answeredNow).toBe(mailPolicy().route.receiptPerPeer.max);
    // MAIL-CELL-BY-CAUSE: a letter whose cause is not known makes no cell and stays unread for its owner, answered or not
    expect(w.store.listByRecipient('TC', 0, 10).map(m => m.id)).toEqual(ids);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(start.getTime() + 10 * MIN), w.port);
    for (const id of ids) expect(w.replies(id).length).toBe(1);
  });

  test('r5: the duty list unreadable · past the window → the OP ask stays unread, an old answer (ack-only) is still acked · readable again → one answer', () => {
    const old = new Date('2026-12-17T03:00:00.000Z');
    const w = world(old);
    const id = w.ask('OP', 'TC', '[OP · 오더] 정책 못 읽는 동안 창 지남').id;
    const answer = w.store.post({ from: 'GUARDIAN', to: 'TC', kind: 'reply', body: '[GUARDIAN] 지난 답' } as Parameters<typeof w.store.post>[0], { dedupe: false }).id;
    const now = new Date(old.getTime() + (mailPolicy().maxAgeMin + 60) * MIN);
    w.tick(now);
    expect(() => intakeOrganMail(tc(), 'tc-super-agent', w.root, now, w.port, mailPolicy(), undefined, () => null)).not.toThrow();
    const unread = w.store.listByRecipient('TC', 0, 10).map(m => m.id);
    expect(unread).toContain(id);
    expect(unread).not.toContain(answer);
    expect(w.replies(id).length).toBe(0);
    intakeOrganMail(tc(), 'tc-super-agent', w.root, new Date(now.getTime() + 10 * MIN), w.port);
    expect(w.replies(id).length).toBe(1);
    expect(w.store.listByRecipient('TC', 0, 10).map(m => m.id)).not.toContain(id);
  });

  test('real silence still alarms: an OP ask nobody answered is one «미회신» row after its deadline', () => {
    const start = new Date('2026-12-19T03:00:00.000Z');
    const w = world(start);
    const id = w.ask('OP', 'GUARDIAN', '[OP · 오더] 부하 원인 상위 3').id;
    expect(w.overdue(new Date(start.getTime() + 60 * MIN)).map(a => a.id)).toContain(id);
  });
});
