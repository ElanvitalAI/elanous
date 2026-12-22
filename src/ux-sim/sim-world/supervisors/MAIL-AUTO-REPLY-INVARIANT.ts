// SIM-WORLD supervisors · MAIL-AUTO-REPLY-INVARIANT (0.4.13 P0 · CEO 12-12 15:4x «메시지 노이즈가 섞이지 않도록 근본 구조 개선»).
// A synthetic 24h ledger replayed through MsgStore.post() with producers that keep the old habit (organs answer every mail · the
// gate desk refuses every non-request · TC writes to itself). The invariant lives only in the store. KPIs are computed from the ledger
// and must equal the answer derived from the injection plan:
//   C1  template answers to automatic mail → receipt rows on the original, not mail
//   C2  answer-of-answer rows 0 (2-cycle ping-pong 0) · self-loop rows 0 (bell instead)
//   C3  every injected request arrives as mail · a hand's request gets its receipt as mail
//   E1 organ ↔ organ receipts · E2 GATE-DESK refusing a non-request · E3 a hand's reply passes
//   control: the same producers without the invariant grow ping-pong (the scene sees the fault)
// No shadow mode — the verdict is the live write path.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { AUTO_REPLY_OFF, readAutoReplyPolicy, type AutoReplyPolicy } from '../../../kit/mail-door/auto-reply.js';
import { readReaderRegistry } from '../../../kit/mail-door/readers.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface Inject { from: string; to: string; kind: string; door: string | null; every: number }
const fixture = parse(readFileSync(new URL('../../worlds/packs/supervisors/MAIL-AUTO-REPLY-INVARIANT.yaml', import.meta.url), 'utf8')).fixture as {
  start: string; tick_min: number; hours: number; baseline_hours: number; organs: Record<string, string>; per_tick: Inject[]; self_per_tick: { from: string; door: string; n: number };
};
const MIN = 60_000; // not-policy: scenario clock unit
const GATE = 'GATE-DESK';
const HAND = 'HAND-04';
const GATE_DOOR = 'graph:gate-desk-agent';
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

interface Kpi { mail: number; pingpong: number; selfLoop: number; held: number; receipts: number; handReceiptMail: number; handReplies: number; requestsDelivered: number }

function replay(ctx: SimWorldScenarioContext, name: string, hours: number, autoReply: AutoReplyPolicy): { kpi: Kpi; ticks: number } {
  const root = join(ctx.universeRoot, `auto-reply-${name}-${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const clock = { t: Date.parse(fixture.start) };
  // TC-ORG-REPARENT (#47064): these readers actually run below; a silent-TC probe would route to its deputy.
  const store = new MsgStore(join(root, 'messages.db'), { now: () => new Date(clock.t), autoReply, readers: readReaderRegistry(), readerProbe: address => address in fixture.organs || address === HAND || address === GATE, cosDoor: null, addressBook: null });
  const ticks = Math.round((hours * 60) / fixture.tick_min);
  let seq = 0;
  for (let k = 0; k < ticks; k++) {
    clock.t = Date.parse(fixture.start) + k * fixture.tick_min * MIN;
    for (const i of fixture.per_tick) if (k % i.every === 0) store.post({ from: i.from, to: i.to, kind: i.kind, body: `[synthetic ${i.kind}] ${i.from} → ${i.to} #${seq++}`, ...(i.door ? { door: i.door } : {}) });
    for (let n = 0; n < fixture.self_per_tick.n; n++) store.post({ from: fixture.self_per_tick.from, to: fixture.self_per_tick.from, kind: 'event', body: `[synthetic self] #${seq++}`, door: fixture.self_per_tick.door });
    clock.t += MIN;
    // old habit: every organ answers every unread mail with an intake receipt; the gate desk refuses every non-request
    for (const [organ, door] of Object.entries(fixture.organs)) {
      for (const m of store.list(organ, 0, 1000)) {
        if (m.from !== organ) store.post({ from: organ, to: m.from, kind: 'reply', replyTo: m.id, body: `[${organ} 기관 접수] #${m.id}`, door });
        store.ackMessage(organ, m.id);
      }
    }
    // E3: the hand answers each receipt to its own request once (a turn · no door) — it must stay mail, and the organ's receipt to it too
    for (const m of store.list(HAND, 0, 1000)) {
      const orig = m.replyTo !== undefined ? store.getMessage(m.replyTo) : null;
      if (orig && orig.from === HAND && orig.kind === 'request') store.post({ from: HAND, to: m.from, kind: 'reply', replyTo: m.id, body: `[hand] ok #${m.id}` });
      store.ackMessage(HAND, m.id);
    }
    for (const m of store.list(GATE, 0, 1000)) {
      if (m.kind !== 'request') store.post({ from: GATE, to: m.from, kind: 'reply', replyTo: m.id, body: '게이트 요청 유형을 확인할 수 없습니다. pregate 요청에는 PR 번호와 전체 head SHA를 넣어 주세요.', door: GATE_DOOR });
      store.ackMessage(GATE, m.id);
    }
  }
  const q = (sql: string): number => (store.db.query(sql).get() as { n: number }).n;
  const kpi: Kpi = {
    mail: q('SELECT COUNT(*) AS n FROM msg_messages'),
    pingpong: q(`SELECT COUNT(*) AS n FROM msg_messages a JOIN msg_messages o ON o.id = a.reply_to WHERE a.door IS NOT NULL AND o.door IS NOT NULL AND o.reply_to IS NOT NULL`),
    selfLoop: q('SELECT COUNT(*) AS n FROM msg_messages WHERE door IS NOT NULL AND sender = recipient'),
    held: q("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'msg_reader_held'") ? q('SELECT COUNT(*) AS n FROM msg_reader_held') : 0,
    receipts: q("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'msg_receipts'") ? q("SELECT COUNT(*) AS n FROM msg_receipts WHERE state IN ('accepted', 'rejected')") : 0,
    handReceiptMail: q("SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = 'HAND-04' AND kind = 'reply'"),
    handReplies: q("SELECT COUNT(*) AS n FROM msg_messages WHERE sender = 'HAND-04' AND kind = 'reply'"),
    requestsDelivered: q("SELECT COUNT(*) AS n FROM msg_messages WHERE kind = 'request'"),
  };
  store.close();
  return { kpi, ticks };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = readAutoReplyPolicy();
  if (policy.problems.length) return fail('policy-problems', policy.problems);
  // ── control: no invariant, 6h ──
  const off = replay(ctx, 'off', fixture.baseline_hours, AUTO_REPLY_OFF);
  if (off.kpi.pingpong <= off.ticks) return fail('control-no-pingpong', off.kpi);
  // ── 24h with the invariant ──
  const on = replay(ctx, 'on', fixture.hours, policy);
  const T = on.ticks;
  const count = (i: Inject) => Math.ceil(T / i.every);
  const injected = fixture.per_tick.reduce((s, i) => s + count(i), 0);
  const requests = fixture.per_tick.filter((i) => i.kind === 'request').reduce((s, i) => s + count(i), 0);
  const handReq = fixture.per_tick.filter((i) => !i.door && i.to in fixture.organs).reduce((s, i) => s + count(i), 0);
  const doorToOrgan = fixture.per_tick.filter((i) => i.door && i.to in fixture.organs).reduce((s, i) => s + count(i), 0);
  const toGate = fixture.per_tick.filter((i) => i.to === GATE && i.kind !== 'request').reduce((s, i) => s + count(i), 0);
    const answer: Kpi = {
    mail: injected + handReq * 3,             // injected rows ⊕ per hand request: organ receipt · the hand's reply · the organ's receipt to that reply
    pingpong: 0, selfLoop: 0,
    held: 0,                                  // nothing held: answers become receipt rows (evidence = the answer) · self mail = bells
    receipts: doorToOrgan + toGate,
    handReceiptMail: handReq * 2,             // the receipt to the request ⊕ the receipt to the hand's reply (turn mail is never folded)
    handReplies: handReq,
    requestsDelivered: requests,
  };
  const diff = (Object.keys(answer) as (keyof Kpi)[]).filter((k) => on.kpi[k] !== answer[k]).map((k) => `${k}: ${on.kpi[k]} ≠ ${answer[k]}`);
  ctx.recorder.event('kpi', { on: on.kpi, answer, control6h: off.kpi });
  if (diff.length) return fail('kpi-mismatch', diff.join(' · '));
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIL-AUTO-REPLY-INVARIANT',
  title: 'A receipt is not mail: 24h of answer-everything producers → ping-pong 0 · self loops 0 · every real request arrives',
  run: scene,
}];
