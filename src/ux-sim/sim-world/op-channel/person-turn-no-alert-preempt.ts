// SIM-WORLD op-channel · OP-PERSON-TURN-NO-ALERT-PREEMPT (DIR-PERSON-TURN-NO-ALERT-PREEMPT · 대표 12-19 07:4x «DIRECTOR 가
// 대표의 말을 제대로 수행할 수 없는 구조를 고친다»).
// Live root (12-19 07:10–07:12 KST, DIRECTOR = OP seat p32320c44): a CEO line «연방 전체 상황을 10줄로» was running; COS's
// overdue-ask reminder #435575 (kind/intent alert → first-class incident · P0) arrived, steered into the person's turn,
// detached its running Bash (turn-life capsule-detached reason steer-preempt) and the model answered the reminder first —
// the CEO's answer came 2 min later behind mail work. COS sends these reminders in bursts (#435490–#435497: 8 at once).
// This scene replays it with the REAL queue, the REAL notice producer (first-class lane policy from the shipped YAML) and
// the REAL finish-first OP batch. Only the clock is seamed. Five seeds per run; expectations are literals.
//   P1 person turn open · a burst of 1–8 machine alerts (COS reminders) → every one held (no steer into the person's turn)
//   P2 person turn open (seat work in progress) · crown mail, a release stop and the CEO's proxy (rank 1 · P1) → steer now
//   P3 person turn ends → the idle boundary passes the held alerts at once (P0 · not held for the pulse batch) · nothing lost
//   P4 a machine (auto) turn → the gate stands aside ('none'): the old incident lane is unchanged outside a person's turn
// The scene runs personTurnMailGate — the very function tui/entry.ts enqueueMidTurn calls first — so removing or
// mis-wiring the gate turns it RED.
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createChildNoticeProducers, type SeatMessageNoticeInput } from '../../../tui/core/notice-producers.js';
import { createQueueFinishFirst, personTurnMailGate } from '../../../tui/queue-finish-first.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const T0 = Date.parse('2026-12-19T07:10:00+09:00');
const pick = (rnd: () => number, lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));

function opSeat(start: number) {
  let t = start;
  const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {}, now: () => t });
  const producers = createChildNoticeProducers(queue);
  const ff = createQueueFinishFirst({ now: () => t, opBatch: true });
  let nextId = 435_490;
  const mail = (fields: Partial<SeatMessageNoticeInput> & { sender: string; body: string }) => {
    const id = nextId++;
    producers.seatMessageArrived({ id, recipient: 'OP', createdAt: new Date(t).toISOString(), ...fields });
    const row = queue.logicalItems.find((item) => item.msgId === id);
    return { id, row };
  };
  const cosReminder = (n: number) => mail({ sender: 'COS', kind: 'alert', intent: 'alert', refs: ['cos:unanswered', `msg:${435_100 + n}`],
    body: `[COS · 미회신] #${435_100 + n} OP → BRD · 기한 22:08Z 지남(${n}분) · 답 0 · 완료 영수 0` });
  /** The TUI's own mid-turn gate (entry.ts enqueueMidTurn runs exactly this function first): held · steer · none. */
  const midTurn = (row: { msgId?: number }) => personTurnMailGate(ff, queue.logicalItems, row.msgId!, t).kind;
  return { queue, ff, mail, cosReminder, midTurn, advance: (ms: number) => { t += ms; } };
}

function personTurnScene(seed: number, rnd: () => number): SimWorldScenarioOutcome | Record<string, unknown> {
  const s = opSeat(T0 + seed * 10_000);
  s.ff.noteTurnEnd({ workInProgress: true }); // the seat's own work is open (requirement continuation due)
  s.ff.noteHumanTurn(); // the CEO's line opens the turn
  s.ff.noteTurnStarted();
  if (!s.ff.personTurn()) return fail('person-turn-not-open', `seed ${seed}`);
  // P1 — a burst of machine alerts during the person's turn
  const burst = pick(rnd, 1, 8);
  const alerts: number[] = [];
  for (let i = 0; i < burst; i += 1) {
    s.advance(pick(rnd, 0, 3) * 1_000);
    const { id, row } = s.cosReminder(i);
    if (!row) return fail('alert-not-queued', `seed ${seed}: #${id}`);
    if (row.firstClass !== 'incident') return fail('alert-not-incident', `seed ${seed}: #${id} firstClass ${String(row.firstClass)} (the live reminder was first-class incident)`);
    const action = s.midTurn(row);
    if (action !== 'held') return fail('alert-preempted-person-turn', `seed ${seed}: #${id} ${action}`);
    alerts.push(id);
  }
  // P2 — the person's side and the brake still cut in
  const crown = s.mail({ sender: 'CLAUDE-OP', kind: 'request', intent: 'request', crownDirective: `CD-1219-${seed}`, body: `crown seed ${seed}: 지금 답해` });
  if (!crown.row || s.midTurn(crown.row) !== 'steer') return fail('crown-not-steered', `seed ${seed}: ${crown.row ? s.midTurn(crown.row) : 'not queued'}`);
  s.queue.cancel(crown.row.id, 'mid-turn-carried');
  const stop = s.mail({ sender: 'RELEASE-ROCKET', kind: 'release-stop', intent: 'alert', body: `seed ${seed}: release stop` });
  if (!stop.row || s.midTurn(stop.row) !== 'steer') return fail('release-stop-not-steered', `seed ${seed}`);
  s.queue.cancel(stop.row.id, 'mid-turn-carried');
  // the CEO's proxy (rank 1 · a P1 request) steers in at once even while the seat's work is open (never the 60 s P1 gate)
  const proxyId = 436_000 + seed;
  s.queue.enqueueNotice(`[CLAUDE-OP · 대리] seed ${seed}: 지금 확인`, 'seat-mail', { msgId: proxyId, mailClass: 'P1', mailRank: 1, mailIntent: 'request', mailKind: 'request' });
  if (s.midTurn({ msgId: proxyId }) !== 'steer') return fail('proxy-not-steered', `seed ${seed}: ${s.midTurn({ msgId: proxyId })}`);
  const proxyRow = s.queue.logicalItems.find((item) => item.msgId === proxyId)!;
  s.queue.cancel(proxyRow.id, 'mid-turn-carried');
  // P3 — the person's turn ends: the held alerts start at once, none lost
  s.advance(pick(rnd, 30, 120) * 1_000);
  s.ff.noteTurnEnd({ workInProgress: false });
  if (s.ff.personTurn()) return fail('person-turn-not-closed', `seed ${seed}`);
  s.queue.setSeatIdle(true);
  const verdict = s.ff.decide(s.queue.logicalItems);
  const heldIds = 'heldIds' in verdict ? verdict.heldIds : [];
  const alertRows = s.queue.logicalItems.filter((item) => item.msgId !== undefined && alerts.includes(item.msgId));
  if (alertRows.length !== alerts.length) return fail('alerts-lost', `seed ${seed}: ${alertRows.length} of ${alerts.length} still queued`);
  if (verdict.kind === 'hold' || alertRows.some((row) => heldIds.includes(row.id))) return fail('alerts-held-after-person-turn', `seed ${seed}: ${JSON.stringify(verdict)}`);
  const order = alertRows.map((row) => row.msgId);
  if (JSON.stringify(order) !== JSON.stringify(alerts)) return fail('alerts-reordered', `seed ${seed}: ${JSON.stringify(order)} want ${JSON.stringify(alerts)}`);
  // P4 — an auto turn: a machine alert keeps the incident steer
  s.ff.noteTurnStarted();
  const auto = s.cosReminder(99);
  if (!auto.row || s.midTurn(auto.row) !== 'none') return fail('auto-turn-alert-gated', `seed ${seed}: ${auto.row ? s.midTurn(auto.row) : 'not queued'}`);
  return { seed, burst, heldDuringPersonTurn: alerts.length, boundary: verdict.kind };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-PERSON-TURN-NO-ALERT-PREEMPT',
  title: "A CEO line's turn on the OP seat: a burst of COS overdue-ask alerts is held (no steer into the person's turn) · crown and release-stop still cut in · the alerts start at the turn end, none lost · an auto turn keeps the incident steer (5 seeds)",
  async run(ctx) {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 5; i += 1) {
      const out = personTurnScene(ctx.seed + i, ctx.random);
      if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
      rows.push(out);
    }
    ctx.recorder.event('op-channel:person-turn-no-alert-preempt', { engine: ctx.engine, seeds: [ctx.seed, ctx.seed + 4], rows });
    return { ok: true };
  },
}];
