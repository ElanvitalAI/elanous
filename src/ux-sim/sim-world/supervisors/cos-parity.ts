// SIM-WORLD supervisors · LOOP-TAB-PARITY 첫 걸음(COS) ⊕ DEPENDENCY-WAIT-PARK (대표 11-30 07:5x «COS 도 탭처럼 루프 에이전트와 소통» ·
// 08:0x «대행 0»). Every scene drives the REAL path: supervisorTick over graphs/loop-agents/steward-mail/agent.yaml with the REAL
// kind (mail-queue.observe) and its REAL live doors on a universe MsgStore ⊕ the REAL shared own-inbox door (src/loop-agent/own-inbox.ts)
// ⊕ the REAL ✋ timer (sweepHandRaises · hand-routes.yaml hqNext) ⊕ the REAL route liveness (loopAgentTickLiveness). Only Jev, the
// inherited sorting tick, the upper model and the voice's LLM line are ports. Expectations are independent literals (rule 11).
//   SUP-COS-INBOX            — a tab asks COS (question · done-bound request · ✋): answered in the same tick (≤ 15 min) in one line
//                              with reply_to ⊕ `근거 msg:<id>` · receipts delivered → seen · acked · the request is a bus commitment ·
//                              the ✋ gets COS's first response (escalated up with its judgment, no 10-min silence) · `msg route`
//                              liveness = live from the last tick · the next tick adds nothing.
//   SUP-COS-DEPENDENCY-WAIT  — 5 DEPENDENCY_WAIT ✋ at OP → COS parks each on its owner (waiting-on ref, else TC) for 60 min ⊕ the
//                              next cell · ONE «확인 요청» per owner · no brief to OP · a ✋ OP leaves 10 min goes to COS (hqNext),
//                              COS answers it, the chain never bounces back · CLAUDE-OP 0 mails.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { loopAgentTickLiveness } from '../../../loops/inbox-liveness.js';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { buildFederationLadder, handClosedOn, readHandMail, sweepHandRaises } from '../../../msg/hand-raise-ladder.js';
import { busPost, readBus } from '../../../op-context-bus/bus.js';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { readStewardMailPolicy, stewardRoute } from '../../../kit/mail-route/steward-mail.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { sceneAgentRoot } from './scene-agent-root.js';

const ID = 'steward-mail';
const COS = 'COS';
const MIN = 60_000; // not-policy: unit conversion (the scenario clock unit)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];
type Jev = (body: string) => { word: string | null; p: number } | null;

interface World { store: MsgStore; storePath: string; stateRoot: string; T0: number; ladder: ReturnType<typeof buildFederationLadder>; tick: (min: number) => Promise<{ report: TickReport; inbox: Awaited<ReturnType<typeof answerOwnInbox>> }>; close: () => void }

/** `policies` = scene-scoped overrides of the shipped agent.yaml numbers (scene-agent-root.ts) (e.g. a flood scene lifts items_per_tick_max — the per-tick
 *  item cap itself is the COS-V4-E* scenes' subject, cos-mail-tick-v4.ts). */
export function world(ctx: Pick<SimWorldScenarioContext, 'universeRoot'>, tag: string, o: { jev: Jev; hands: readonly string[]; policies?: Readonly<Record<string, number>> }): World {
  const root = join(ctx.universeRoot, tag); mkdirSync(join(root, 'msg'), { recursive: true });
  const stateRoot = join(root, 'state'); mkdirSync(stateRoot, { recursive: true });
  const storePath = join(root, 'msg', 'messages.db');
  const store = new MsgStore(storePath);
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', ...o.hands] }] });
  const card = loadCard(ID);
  const agentRoot = o.policies ? sceneAgentRoot(root, ID, o.policies) : undefined;
  const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  const deps: MailQueueDeps = { ...live, jev: async (item) => o.jev(item.body), stewardTick: async () => 'sorting tick (port)', recommend: async () => null };
  const body = createMailQueueBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, ID, card.supervisor), post: () => null, beat: () => {} };
  const T0 = Date.now();
  // the cli tick in order: the body (OP queue ⊕ ✋ on COS) → the own-inbox door (plain mail to COS · the voice's line is a port)
  const tick = async (min: number) => {
    const now = new Date(T0 + min * MIN);
    const { report } = await supervisorTick(card, body, ports, now, ...(agentRoot ? [agentRoot] as const : []));
    const inbox = await answerOwnInbox({ address: card.address, store, l0: card.supervisor, now,
      voice: async (m) => ({ reply: `${m.from} 님 — #${m.id} 확인했다. OP 대기열은 원장 그대로 · 다음 틱에 다시 본다\n— 근거: mail:${m.id}`, refs: [`mail:${m.id}`], folded: false }),
      bus: (item, space) => { const r = busPost(stateRoot, item, { space }); return r.kind === 'posted' ? r.entry.id : r.id; } });
    return { report, inbox };
  };
  return { store, storePath, stateRoot, T0, ladder, tick, close: () => store.close() };
}

const post = (s: MsgStore, m: MessageEnvelope): number => s.post(m, { dedupe: false }).id;
const hand = (seat: string, to: string, n: number, refs: string[], line: string): MessageEnvelope => ({ from: seat, to, kind: 'request', intent: 'decision',
  refs: [`block:blk-${seat.toLowerCase()}-${n}`, `seat:${seat}`, ...refs], body: `[✋ NEED HUMAN · ${seat}] ${line} · 원하는 것: 이 막힘을 풀 결정·입력` });
const toSeat = (s: MsgStore, seat: string) => s.db.query('SELECT id, sender, body, refs_json FROM msg_messages WHERE recipient = ? ORDER BY id').all(seat) as Array<{ id: number; sender: string; body: string; refs_json: string | null }>;
const receiptStates = (s: MsgStore, id: number) => s.listReceipts({ messageId: id }).filter(r => r.recipient === COS).map(r => r.state);

async function sceneInbox(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, `inbox-${seed}`, { hands: ['HAND-05'], jev: () => null });
    try {
      const q = post(w.store, { from: 'BRD', to: COS, kind: 'question', body: `s${seed} OP 대기열 몇 통이고 가장 오래된 건?` });
      const r = post(w.store, { from: 'TC', to: COS, kind: 'request', intent: 'request', doneWhen: 'OP 앞 판정 우편 0통', body: `s${seed} OP 앞 판정 우편 접어 주세요` });
      const h = post(w.store, hand('HAND-05', COS, seed, ['reason:HUMAN_DECISION', 'hand-ask:design-decision:*'], `s${seed} 칸 SYN-1 범위가 OP 결정인가`));
      const { inbox } = await w.tick(0);
      for (const id of [q, r]) {
        const rep = w.store.listReplies(id).filter(m => m.from === COS);
        if (rep.length !== 1) return fail('one-reply', `seed ${seed} #${id}: ${rep.length}`);
        if (rep[0]!.body.includes('\n') || !rep[0]!.body.includes(`msg:${id}`)) return fail('one-line-with-id', `seed ${seed}: ${rep[0]!.body}`);
        const waited = Date.parse(rep[0]!.createdAt) - Date.parse(w.store.getMessage(id)!.createdAt);
        if (!(waited >= 0 && waited <= 15 * MIN)) return fail('answer-within-15m', `seed ${seed}: ${waited}`);
        // ORDER-LEDGER-RECEIPT-SLA (#48459): a replied request records acceptance as well as seen.
        if (JSON.stringify(receiptStates(w.store, id)) !== '["posted","delivered","seen","accepted"]') return fail('receipts-seen', `seed ${seed}: ${JSON.stringify(receiptStates(w.store, id))}`);
        if (w.store.explicitAck(COS, id) !== 'acked') return fail('acked', `seed ${seed} #${id}`);
      }
      const commit = readBus(w.stateRoot, 'OP').filter(i => i.type === 'commitment' && i.from === COS && i.owner === COS && i.doneWhen === 'OP 앞 판정 우편 0통' && i.refs.includes(`msg:${r}`));
      if (commit.length !== 1) return fail('bus-commitment', `seed ${seed}: ${JSON.stringify(readBus(w.stateRoot, 'OP'))}`);
      const handRow = readHandMail(w.store, h)!;
      if (handClosedOn(w.store, handRow) !== 'escalated') return fail('hand-first-response', `seed ${seed}: ${handClosedOn(w.store, handRow)}`);
      const up = toSeat(w.store, 'OP').filter(m => m.sender === COS && m.body.includes('[COS · 1차 응답]') && (m.refs_json ?? '').includes(`hand-escalated-from:${h}`));
      if (up.length !== 1) return fail('first-response-up', `seed ${seed}: ${toSeat(w.store, 'OP').map(m => m.body.slice(0, 80)).join(' | ')}`);
      const alive = loopAgentTickLiveness(agentHome(w.stateRoot, ID), w.T0 + 1 * MIN);
      if (alive.state !== 'live') return fail('route-live', `seed ${seed}: ${JSON.stringify(alive)}`);
      const second = await w.tick(3);
      if (second.inbox.read !== 0 || toSeat(w.store, 'OP').filter(m => m.sender === COS).length !== 1) return fail('second-tick-quiet', `seed ${seed}: ${JSON.stringify(second.inbox)}`);
      if (toSeat(w.store, 'CLAUDE-OP').length) return fail('no-claude-op', `seed ${seed}`);
      ctx.recorder.event('sup:cos-inbox', { seed, inbox, escalated: up[0]!.id });
    } finally { w.close(); }
  }
  return { ok: true };
}

async function sceneDependencyWait(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const hands = ['HAND-61', 'HAND-62', 'HAND-63', 'HAND-64', 'HAND-65', 'HAND-66'];
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, `depwait-${seed}`, { hands, jev: () => ({ word: 'decision', p: 0.9 }) });
    try {
      const waits = [0, 1, 2, 3, 4].map(i => post(w.store, hand(hands[i]!, 'OP', seed, ['reason:DEPENDENCY_WAIT', 'hand-ask:design-decision:*', ...(i === 4 ? ['waiting-on:JUD'] : [])],
        `s${seed} TC 발사 원장 확인 필요 · 재발사 금지 ${i}`)));
      await w.tick(0);
      for (const [i, id] of waits.entries()) {
        const out = w.store.listReplies(id).filter(m => (m.refs ?? []).includes('hand-outcome:resolve'));
        const owner = i === 4 ? 'JUD' : 'TC';
        if (out.length !== 1) return fail('parked', `seed ${seed} #${id}: ${out.length}`);
        const b = out[0]!.body;
        if (!b.includes('재개 — 기다리지 않는다') || !b.includes('eln work next') || !b.includes('공유 runner 재발사') || !b.includes('[COS · 비서실장 · 규칙 dependency-wait]')) return fail('park-text', `seed ${seed}: ${b.slice(0, 200)}`);
        if (!(out[0]!.refs ?? []).includes(`hand-owner:${owner}`)) return fail('owner', `seed ${seed} #${id}: ${JSON.stringify(out[0]!.refs)}`);
        const dl = Date.parse((out[0]!.refs ?? []).find(x => x.startsWith('hand-deadline:'))!.slice('hand-deadline:'.length)) - w.T0;
        if (dl !== 60 * MIN) return fail('deadline-60', `seed ${seed}: ${dl}`);
      }
      const asks = (seat: string) => toSeat(w.store, seat).filter(m => m.sender === COS && m.body.includes('[COS · 확인 요청 · 규칙 dependency-wait]'));
      if (asks('TC').length !== 1 || asks('JUD').length !== 1) return fail('one-ask-per-owner', `seed ${seed}: TC ${asks('TC').length} · JUD ${asks('JUD').length}`);
      if (toSeat(w.store, 'OP').some(m => m.sender === COS)) return fail('no-brief-to-op', `seed ${seed}`);
      // a ✋ OP holds with no fixed answer: Jev down for it → brief · OP silent 10 min → the timer gives it to COS (hqNext), not CLAUDE-OP
      const other = post(w.store, hand(hands[5]!, 'OP', seed, ['reason:NO_WORK', 'hand-ask:design-decision:*'], `s${seed} 설계 선택 A/B`));
      const deps = (min: number) => ({ ladder: w.ladder, now: () => w.T0 + min * MIN, raiseDecision: () => {} });
      const at = readHandMail(w.store, other)!.createdAtMs;
      const swept = sweepHandRaises(w.store, { ...deps(0), now: () => at + 11 * MIN });
      if (JSON.stringify(swept.map(d => d.to)) !== '["COS"]') return fail('hq-next-cos', `seed ${seed}: ${JSON.stringify(swept)}`);
      await w.tick(12);
      const back = toSeat(w.store, 'OP').filter(m => m.sender === COS && m.body.includes('[COS · 1차 응답]'));
      if (back.length !== 1) return fail('cos-answers-forwarded', `seed ${seed}: ${back.length}`);
      const later = sweepHandRaises(w.store, { ...deps(0), now: () => at + 45 * MIN });
      if (later.length) return fail('no-bounce', `seed ${seed}: ${JSON.stringify(later)}`);
      if (toSeat(w.store, 'CLAUDE-OP').length) return fail('claude-op-zero', `seed ${seed}: ${toSeat(w.store, 'CLAUDE-OP').length}`);
      ctx.recorder.event('sup:cos-dependency-wait', { seed, parked: waits.length, asks: 2, forwarded: swept[0]!.mailId });
    } finally { w.close(); }
  }
  return { ok: true };
}

/** COS 문 3단 (대표 11-30 08:1x · OPS-RULES «OP 우편 3단 정책 — COS 문»): 100 mails to OP — ① crown stays at OP; P0 · incident reach the OP organ through COS · ② important 7 (✋ 2 · decision 5) wait in COS's box: 2 ✋ COS can answer (runner-status) are answered and leave · the other 5
 *  become ONE card after the 30-min window (CROWN 12-03 · steward-mail brief_window_min) (no card before it · Jev asked once per row) · ③ routine 90 sit in COS's box and fold into
 *  ONE card · every row handled once · COS's voice answers none of them · the steward stale 16 min → held in COS's box · 121 min → the door opens · the ledger
 *  keeps the original addressee. */
async function sceneDoor(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = readCosDoorPolicy();
  if (!policy) return fail('door-policy', 'graphs/policies/cos-door.yaml refused');
  for (const seed of seeds(ctx.seed)) {
    const hands = Array.from({ length: 10 }, (_, i) => `HAND-${70 + i}`);
    let jevCalls = 0;
    // the 100-mail flood is classified in one tick here (items_per_tick_max 100 ≥ the 97 door rows) — this scene is about the tiers
    const w = world(ctx, `door-${seed}`, { hands, policies: { items_per_tick_max: 100 }, jev: (b) => { jevCalls += 1; return b.includes('수행선') ? { word: 'runner-status', p: 0.9 } : null; } });
    let age = 1 * MIN;
    const door = new MsgStore(w.storePath, { cosDoor: { policy, stewardAgeMs: () => age } });
    try {
      const urgent = [
        post(door, { from: 'TC', to: 'OP', kind: 'request', crownDirective: 'CEO 11-30', body: `s${seed} CEO 원문 전달` }),
        post(door, { from: 'HAND-70', to: 'OP', kind: 'request', priority: 1, body: `s${seed} P0 막힘` }),
        post(door, { from: 'GUARDIAN', to: 'OP', kind: 'request', priority: 2, refs: ['incident:P1'], body: `s${seed} 사고 P1: 원장 쓰기 실패` }),
      ];
      const runner = [0, 1].map(i => post(door, hand(hands[i + 1]!, 'OP', seed * 10 + i, ['reason:HUMAN_DECISION', 'hand-ask:ambiguous:*'], `s${seed} 수행선 생사 모름 ${i} — 중복 실행 금지`)));
      const other = [
        // no ✋ among the windowed five: a ✋ in a held batch makes it go at once (STUCK-HAND-DETECTION ⓔ · a waiting hand is not news)
        ...[0, 1, 2, 3, 4].map(i => post(door, { from: 'TC', to: 'OP', kind: 'request', intent: 'decision', body: `s${seed} 결정 요청 ${i}: 순서 A/B` })),
      ];
      const kinds = ['info', 'status', 'report', 'coord'];
      const routine = Array.from({ length: 90 }, (_, i) => post(door, { from: hands[i % 10]!, to: 'OP', kind: kinds[i % 4]!, intent: 'info', body: `s${seed} 진행 ${i}: 칸 C-${i} 시험 통과` }));
      const box = (seat: string) => (w.store.db.query('SELECT id FROM msg_messages WHERE recipient = ? ORDER BY id').all(seat) as Array<{ id: number }>).map(r => r.id);
      const tierOf = (id: number) => (w.store.getMessage(id)!.refs ?? []).find(r => r.startsWith('door-tier:')) ?? '-';
      // OP-SENDERS-REROUTE (#44661): crown remains in the Director box; incidents wake the organ through COS.
      if (JSON.stringify(box('OP')) !== JSON.stringify(urgent.slice(0, 1))) return fail('op-gets-crown-only', `seed ${seed}: ${JSON.stringify(box('OP'))}`);
      if (JSON.stringify(box(COS)) !== JSON.stringify([...urgent.slice(1), ...runner, ...other, ...routine])) return fail('cos-gets-urgent-important-and-routine', `seed ${seed}: ${box(COS).length}`);
      if (urgent.slice(1).some(id => tierOf(id) !== 'door-tier:urgent')) return fail('urgent-to-organ', `seed ${seed}`);
      if ([...runner, ...other].some(id => tierOf(id) !== 'door-tier:important') || routine.some(id => tierOf(id) !== 'door-tier:routine')) return fail('tiers', `seed ${seed}`);
      if (![...urgent.slice(1), ...runner, ...other, ...routine].every(id => (w.store.getMessage(id)!.refs ?? []).includes('forwarded-from:OP'))) return fail('ledger-keeps-addressee', `seed ${seed}`);
      const pol = readStewardMailPolicy();
      const reasonOf = (id: number) => { const m = w.store.getMessage(id)!; return stewardRoute({ id, from: m.from, to: 'OP', body: m.body, kind: m.kind ?? null, intent: m.intent ?? null, priority: m.priority ?? null, crownDirective: m.crownDirective ?? null, refs: m.refs ?? [] }, pol)?.reason; };
      if (JSON.stringify(urgent.map(reasonOf)) !== '["crown","p0","p0"]') return fail('urgent-three', `seed ${seed}: ${JSON.stringify(urgent.map(reasonOf))}`);
      const cosCards = () => w.store.list('OP', 0, 1000, { includeAcked: true }).filter(m => m.from === COS);
      const briefCards = () => cosCards().filter(m => (m.refs ?? []).includes('steward-mail:brief'));
      const { inbox } = await w.tick(0);
      if (inbox.read !== 0) return fail('no-voice-on-door-rows', `seed ${seed}: ${JSON.stringify(inbox)}`);
      const answered = runner.filter(id => w.store.listReplies(id).some(m => (m.refs ?? []).includes('hand-outcome:resolve'))).length;
      if (answered !== 2) return fail('fixed-answers-leave', `seed ${seed}: ${answered}`);
      const fold = cosCards().filter(m => (m.refs ?? []).includes('steward-mail:card'));
      if (fold.length !== 1 || !fold[0]!.body.includes('접은 우편 90통')) return fail('one-fold-card-90', `seed ${seed}: ${fold.length} ${fold[0]?.body.slice(0, 80) ?? ''}`);
      const t0 = briefCards();
      if (t0.length !== 1 || !t0[0]!.body.includes('결정 대기 2건') || other.some(id => (t0[0]!.refs ?? []).includes(`msg:${id}`))) return fail('urgent-follow-only-at-0', `seed ${seed}: ${t0.map(m => m.body.slice(0, 80)).join(' | ')}`);
      const callsAt0 = jevCalls;
      await w.tick(16);
      if (briefCards().length !== 1) return fail('no-card-inside-window', `seed ${seed}: ${briefCards().length}`);
      await w.tick(31);
      const cards = briefCards();
      const windowCard = cards.find(m => m.body.includes('30분 묶음'));
      if (cards.length !== 2 || !windowCard || !windowCard.body.includes('결정 대기 5건') || !other.every(id => (windowCard.refs ?? []).includes(`msg:${id}`))) return fail('one-window-card-5', `seed ${seed}: ${cards.map(m => m.body.slice(0, 90)).join(' | ')}`);
      if (jevCalls !== callsAt0) return fail('jev-once-per-row', `seed ${seed}: ${callsAt0} → ${jevCalls}`);
      const left = w.store.list(COS, w.store.getCursor(COS), 1000).filter(m => (m.refs ?? []).some(r => r.startsWith('door-tier:'))).length;
      if (left !== 0) return fail('each-once', `seed ${seed}: ${left} left`);
      if (toSeat(w.store, 'CLAUDE-OP').length) return fail('claude-op-zero', `seed ${seed}`);
      // the steward stops: 16 min since its last tick → (COS-LOOP-V4 stale_mode first-class) the rows wait in COS's box, lost 0 ·
      // past stale_open_after_min (120) → the door opens (② ⊕ ③ go to OP as before)
      age = 16 * MIN;
      const held = [0, 1, 2, 3, 4].map(i => post(door, { from: hands[i]!, to: 'OP', kind: 'status', intent: 'info', body: `s${seed} 멈춘 동안 진행 ${i}` }));
      if (!held.every(id => w.store.getMessage(id)!.to === COS && (w.store.getMessage(id)!.refs ?? []).includes('door-tier:held'))) return fail('stale-held-in-cos', `seed ${seed}: ${held.map(id => `${w.store.getMessage(id)!.to}/${tierOf(id)}`).join(',')}`);
      age = 121 * MIN;
      const late = [0, 1, 2, 3, 4].map(i => post(door, { from: hands[i]!, to: 'OP', kind: 'status', intent: 'info', body: `s${seed} 늦은 진행 ${i}` }));
      if (!late.every(id => w.store.getMessage(id)!.to === 'OP')) return fail('fail-open-to-op', `seed ${seed}`);
      ctx.recorder.event('sup:cos-door', { seed, urgent: urgent.length, important: runner.length + other.length, routine: routine.length, cards: cosCards().length, jevCalls });
    } finally { door.close(); w.close(); }
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'SUP-COS-INBOX', title: 'tab → COS: question ⊕ request answered in one line ≤15 min (reply_to · 근거 msg) · delivered→seen · acked · bus commitment · ✋ first response up · route live · next tick quiet', run: sceneInbox },
  { id: 'SUP-COS-DOOR', title: 'COS 문 3단: urgent 3 → OP at once · important 7 → COS (2 answered · 5 → ONE card after 30 min · Jev once) · routine 90 → COS → one fold card · each once · no voice · stale 16 min → held in COS · 121 min → open', run: sceneDoor },
  { id: 'SUP-COS-DEPENDENCY-WAIT', title: 'DEPENDENCY_WAIT ✋ 5 → COS parks on owner (waiting-on · else TC) 60 min ⊕ next cell · one ask per owner · OP 10 min → COS (hqNext) · no bounce · CLAUDE-OP 0', run: sceneDependencyWait },
];
