// SIM-WORLD supervisors · OP-CHIEF-OF-STAFF (대표 11-30 06:1x «OP 비서실장 바로 착수 · 지능 있는 루프 에이전트» · D-20261129-04 감독 구조
// 변경 = 시뮬 필수). Every scene drives the REAL path: supervisorTick over graphs/loop-agents/steward-mail/agent.yaml (policies ·
// authority · plan hooks) with the REAL shared kind (src/loop-agent/v3/mail-queue-kind.ts) and its REAL live doors
// (liveMailQueueDeps) on a REAL MsgStore in the universe (proxy-ack · ✋ ladder resolve · writer-check · block table · decision-bus
// pointer on the universe bus) — only Jev, the inherited sorting tick and the upper model are ports. Expectations are independent
// literals (rule 11).
//   SUP-CHIEF-55        — OP queue of 55 (info 35 incl. 5 acks · ✋ plan-limit 4 · real decisions 9 = 3 HQ-reason mails ⊕ 1 대표 ⊕ 5 ✋
//                         Jev «decision» · routine requests 7) → OP after one tick: 8 briefs ⊕ 1 card ⊕ the 대표 mail untouched
//                         (reached ≤ decisions ⊕ 1 card) · 4 plan-limit ✋ resolved on the ladder · 5 Jev calls · the next tick
//                         adds nothing.
//   SUP-CHIEF-JEV-DOWN  — Jev answers nothing → every ✋ without a cause climbs (5 briefs · conservative) · plan-limit still answered.
//   SUP-CHIEF-AUTHORITY — Jev runner-status → the fixed run-supervisor answer («읽기·결과 수거·별도 스냅샷 검증은 중복 실행이 아니다»)
//                         · work-refusal → the A-release table answer · the answered block re-raised → a brief (no second answer)
//                         · a pack without runner-status in authority.answer_rules → brief «beyond-authority».
//   SUP-CHIEF-ARRIVAL   — the 211-line exception: a ✋ with a fixed-answer cause rides record-only at arrival; the same with
//                         category:money, a ✋ with no cause and a 대표 mail still wake.
//   SUP-CHIEF-CROWN     — a ceo-request on OP's bus → ONE «소화 초안» card with the approve commands · the next tick none · the
//                         proxy-ack door refuses a 대표 mail even when asked.
//   SUP-CHIEF-OWNERS    — `eln loop owners`: the five KPIs → steward-mail · the steward-mail detector owned by steward-mail · the
//                         guardian no longer keeps op_wakes_per_hour · no KPI with two owners · shown as «COS(steward-mail)».
//   SUP-CHIEF-COS-ALIAS — COS-RENAME: a seat's post to the old STEWARD-MAIL (and to loop:steward-mail) reaches COS · an old brief
//                         from STEWARD-MAIL in OP's queue is the agent's own (never triaged · stays for OP) · the new answer is
//                         from COS · a proxy-ack row by STEWARD-MAIL still reads back and undoes.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, parseMailQueuePack, shippedPackPath, type MailQueueDeps, type MailQueuePack } from '../../../loop-agent/v3/mail-queue-kind.js';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { handledBy, proxyAck, undoProxyAck } from '../../../msg/proxy-ack.js';
import { busPost } from '../../../op-context-bus/bus.js';
import { crownDigestCardRef, type CrownDigestItem } from '../../../op-context-bus/crown-digest-card.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { readStewardMailPolicy, stewardRoute } from '../../../kit/mail-route/steward-mail.js';
import { accountability, ownerLabels, readAgents } from '../../../kit/supervisor-index/owners.js';
import { BUILTIN_MAIL_ADDRESSES_FILE, readMailAddressBook } from '../../../kit/mail-door/addresses.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { sceneAgentRoot } from './scene-agent-root.js';

const REPO = resolve(import.meta.dir, '../../../..');
const ID = 'steward-mail';
const MIN = 60_000; // not-policy: unit conversion (the scenario clock unit)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];
const RUNNER_ANSWER = '읽기·결과 수거·별도 스냅샷 검증은 중복 실행이 아니다';
// COS-RENAME (대표 11-30 07:3x «OP 비서실장도 2~3 글자로»): the chief of staff's mail address · STEWARD-MAIL = its old one.
const CHIEF = 'COS';
const OLD_CHIEF = 'STEWARD-MAIL';

type Jev = (body: string) => { word: string | null; p: number } | null;
interface World { store: MsgStore; stateRoot: string; tick: (min: number) => Promise<TickReport>; jevCalls: number; posts: string[]; close: () => void }

/** `policies` = scene-scoped agent.yaml numbers (scene-agent-root.ts) · `recommend` = the upper model's answer (default: none). */
function world(ctx: SimWorldScenarioContext, tag: string, o: { jev: Jev; pack?: MailQueuePack; hands: readonly string[]; policies?: Readonly<Record<string, number>>; recommend?: (prompt: string) => string | null }): World {
  const root = join(ctx.universeRoot, tag); mkdirSync(root, { recursive: true });
  const stateRoot = join(root, 'state'); mkdirSync(stateRoot, { recursive: true });
  const storePath = join(root, 'msg', 'messages.db'); mkdirSync(join(root, 'msg'), { recursive: true });
  const store = new MsgStore(storePath);
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', ...o.hands] }] });
  const card = loadCard(ID);
  // the writer-check door runs for real on the universe ledger; its read-only lookups (worktree · PRs · commits) are empty literals
  const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  const w: World = { store, stateRoot, jevCalls: 0, posts: [], close: () => store.close(), tick: async () => { throw new Error('unset'); } };
  const deps: MailQueueDeps = {
    ...live,
    ...(o.pack ? { pack: () => o.pack! } : {}),
    jev: async (item) => { w.jevCalls += 1; return o.jev(item.body); },
    stewardTick: async () => 'sorting tick (port)',
    recommend: async (_role, prompt) => o.recommend?.(prompt) ?? null,
  };
  const body = createMailQueueBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, ID, card.supervisor), post: (k, to) => { w.posts.push(`${to}:${k}`); return w.posts.length; }, beat: () => {} };
  // the ledger stamps rows with the wall clock, so the scene clock starts there (ticks move forward from it)
  const T0 = Date.now();
  const agentRoot = o.policies ? sceneAgentRoot(root, ID, o.policies) : undefined;
  w.tick = async (min) => (await supervisorTick(card, body, ports, new Date(T0 + min * MIN), ...(agentRoot ? [agentRoot] as const : []))).report;
  return w;
}

const post = (s: MsgStore, m: MessageEnvelope): number => s.post(m, { dedupe: false }).id;
const hand = (seat: string, n: number, refs: string[], line: string): MessageEnvelope => ({ from: seat, to: 'OP', kind: 'request', intent: 'decision',
  refs: [`block:blk-${seat.toLowerCase()}-${n}`, `seat:${seat}`, ...refs], body: `[✋ NEED HUMAN · ${seat}] ${line} · 원하는 것: 이 막힘을 풀 결정·입력` });
const opQueue = (s: MsgStore) => s.list('OP', s.getCursor('OP'), 1000);
const outcomes = (s: MsgStore) => (s.db.query(`SELECT COUNT(*) AS n FROM msg_messages WHERE refs_json LIKE '%"hand-outcome:resolve"%'`).get() as { n: number }).n;
/** CROWN-DIGEST-TO-BUS (#41385): the upper model's digest — one decision per original it was shown (the prompt's last line is the
 *  originals' JSON) · the brief's one-line recommendation prompt gets none. */
const crownModel = (calls: { n: number }) => (prompt: string): string | null => {
  if (!prompt.startsWith('CEO 원문을')) return null;
  calls.n += 1;
  const originals = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Array<{ sourceId: string; sourceText: string }>;
  return JSON.stringify(originals.map(o => ({ sourceId: o.sourceId, kind: 'decision', target: 'TC', text: `소화: ${o.sourceText.slice(0, 40)}` })));
};
/** The «소화 초안» approval cards on the decision ledger (crown-digest-approval raiseCrownDigestCard) → their drafted items. */
const crownCards = (stateRoot: string): CrownDigestItem[][] => new DecisionLedger({ stateDir: stateRoot }).list({ status: 'all' })
  .filter(c => crownDigestCardRef(c)).map(c => (JSON.parse(c.pendingQuestion!) as { items: CrownDigestItem[] }).items);

/** The 55-mail OP queue (seeded order) → the ids of each family. */
function seed55(s: MsgStore, seed: number, rnd: () => number): { crown: number; planLimit: number[]; jevHands: number[] } {
  const rows: Array<() => number> = [];
  const hands: string[] = [];
  for (let i = 0; i < 30; i++) rows.push(() => post(s, { from: `HAND-${10 + (i % 9)}`, to: 'OP', kind: ['status', 'report', 'coord', 'info'][i % 4]!, intent: 'info', body: `s${seed} 진행 ${i}: 칸 C-${i} 시험 통과 · PR #${41000 + i} 대기` }));
  for (let i = 0; i < 5; i++) rows.push(() => post(s, { from: `HAND-${20 + i}`, to: 'OP', kind: 'ack', intent: 'info', body: `s${seed} ack ${i}` }));
  const planLimit: number[] = []; const jevHands: number[] = [];
  for (let i = 0; i < 4; i++) { const seat = `HAND-${30 + i}`; hands.push(seat); rows.push(() => { const id = post(s, hand(seat, i, ['reason:HUMAN_DECISION', 'cause:plan-limit', 'hand-ask:auto-continue:*'], `plan-limit · auto-continue cap 10/10 · open steps: step ${i}`)); planLimit.push(id); return id; }); }
  for (let i = 0; i < 3; i++) rows.push(() => post(s, { from: `HAND-${40 + i}`, to: 'OP', kind: 'request', intent: 'request', refs: [`reason:${['BUDGET', 'SECURITY', 'CREDENTIAL'][i]}`], body: `s${seed} 결정 필요 ${i}: 유료 VM · 키 · 자격` }));
  let crown = 0;
  rows.push(() => { crown = post(s, { from: 'OP', to: 'OP', kind: 'request', intent: 'decision', crownDirective: 'CEO 11-30 06:1x', body: `s${seed} CEO «OP 비서실장 바로 착수»` }); return crown; });
  for (let i = 0; i < 5; i++) { const seat = `HAND-${50 + i}`; hands.push(seat); rows.push(() => { const id = post(s, hand(seat, i, ['reason:HUMAN_DECISION', 'hand-ask:design-decision:*'], `소유선 충돌 ${i}: guardian 30분 vs J8 20분`)); jevHands.push(id); return id; }); }
  for (let i = 0; i < 7; i++) rows.push(() => post(s, { from: `HAND-${60 + i}`, to: 'OP', kind: 'request', intent: 'request', body: `s${seed} 요청 ${i}: PR #${42000 + i} 봐 주세요` }));
  // seeded order (Fisher–Yates)
  for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rows[i], rows[j]] = [rows[j]!, rows[i]!]; }
  for (const r of rows) r();
  return { crown, planLimit, jevHands };
}
const HANDS55 = [...[30, 31, 32, 33].map(n => `HAND-${n}`), ...[50, 51, 52, 53, 54].map(n => `HAND-${n}`)];

function lcg(seed: number): () => number { let x = seed * 2654435761 % 2 ** 32; return () => { x = (x * 1664525 + 1013904223) % 2 ** 32; return x / 2 ** 32; }; }

async function scene55(ctx: SimWorldScenarioContext, jevDown: boolean): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    // the 55-mail queue is classified in one tick (items_per_tick_max 55) — this scene is about triage; the per-tick item cap is
    // the COS-V4-E* scenes' subject (cos-mail-tick-v4.ts)
    const w = world(ctx, `${jevDown ? 'down' : 'mix'}-${seed}`, { hands: HANDS55, policies: { items_per_tick_max: 55 }, jev: () => (jevDown ? null : { word: 'decision', p: 0.9 }) });
    try {
      const fam = seed55(w.store, seed, lcg(seed));
      const before = opQueue(w.store).length;
      const r = await w.tick(0);
      const q = opQueue(w.store);
      const fromChief = q.filter(m => m.from === CHIEF);
      const briefs = fromChief.filter(m => (m.refs ?? []).includes('steward-mail:brief')).length;
      const cards = fromChief.filter(m => (m.refs ?? []).includes('steward-mail:card')).length;
      const others = q.filter(m => m.from !== CHIEF).map(m => m.id);
      const resolved = outcomes(w.store);
      ctx.recorder.event('sup:chief-55', { seed, jevDown, before, after: q.length, briefs, cards, others, resolved, jevCalls: w.jevCalls, acted: r.acted.length, failed: r.failed, kpi: r.kpi });
      if (before !== 55) return fail('seeded-55', `seed ${seed}: ${before}`);
      // COS-BATCH-OP-INBOUND: the 8 decisions are ONE «결정 대기» card
      if (briefs !== 1) return fail('briefs-one-card', `seed ${seed}: ${briefs}`);
      const card8 = fromChief.find(m => (m.refs ?? []).includes('steward-mail:brief'))!;
      if (!card8.body.includes('결정 대기 8건')) return fail('brief-card-8', `seed ${seed}: ${card8.body.slice(0, 120)}`);
      if (cards !== 1) return fail('card-1', `seed ${seed}: ${cards}`);
      if (JSON.stringify(others) !== JSON.stringify([fam.crown])) return fail('crown-untouched-only', `seed ${seed}: ${JSON.stringify(others)} crown #${fam.crown}`);
      if (q.length !== 3) return fail('reached-three-cards-and-crown', `seed ${seed}: ${q.length}`);
      if (resolved !== 4) return fail('plan-limit-4-resolved', `seed ${seed}: ${resolved}`);
      if (w.jevCalls !== 5) return fail('jev-5', `seed ${seed}: ${w.jevCalls}`);
      if (r.failed.length) return fail('no-failed-acts', `seed ${seed}: ${JSON.stringify(r.failed)}`);
      if (r.kpi !== 55) return fail('kpi-before', `seed ${seed}: ${r.kpi}`);
      const brief = fromChief.find(m => (m.refs ?? []).includes(`msg:${fam.jevHands[0]}`));
      if (!brief || !brief.body.includes(`eln msg hand ${fam.jevHands[0]} resolve|reject`) || !brief.body.includes('추천:')) return fail('brief-shape', `seed ${seed}: ${brief?.body.slice(0, 200) ?? 'none'}`);
      const r2 = await w.tick(3);
      const q2 = opQueue(w.store);
      if (q2.length !== 3 || r2.acted.length) return fail('second-tick-quiet', `seed ${seed}: ${q2.length} ${JSON.stringify(r2.acted)}`);
      if (r2.kpi !== 3) return fail('kpi-after', `seed ${seed}: ${r2.kpi}`);
    } finally { w.close(); }
  }
  return { ok: true };
}

async function sceneAuthority(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const words: Record<string, string> = { runner: 'runner-status', wip: 'work-refusal' };
  const jev: Jev = (b) => ({ word: b.includes('수행선') ? words.runner! : b.includes('work next') ? words.wip! : 'info', p: 0.9 });
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, `auth-${seed}`, { hands: ['HAND-02', 'HAND-03', 'HAND-04'], jev });
    try {
      const runner = post(w.store, hand('HAND-02', seed, ['reason:DEPENDENCY_WAIT', 'hand-ask:ambiguous:*'], 'HAND-06 원격 runner 호스트·PID 생사 확인 못 함 — 수행선 중복 실행 금지'));
      const wip = post(w.store, hand('HAND-03', seed, ['reason:DEPENDENCY_WAIT', 'hand-ask:ambiguous:*'], 'eln work next 거부(WIP) — 무엇을 할까'));
      const r1 = await w.tick(0);
      const replies = (id: number) => w.store.listReplies(id).filter(m => (m.refs ?? []).includes('hand-outcome:resolve'));
      const rr = replies(runner); const rw = replies(wip);
      if (rr.length !== 1 || !rr[0]!.body.includes(RUNNER_ANSWER) || !rr[0]!.body.includes('[COS · 비서실장 · 규칙 runner-status]')) return fail('runner-answer', `seed ${seed}: ${rr.map(m => m.body.slice(0, 160)).join(' | ')}`);
      const aRelease = readStewardMailPolicy().blockAnswer.answers['A-release']!;
      if (rw.length !== 1 || !rw[0]!.body.includes(aRelease.slice(0, 40))) return fail('wip-answer-A', `seed ${seed}: ${rw.map(m => m.body.slice(0, 160)).join(' | ')}`);
      // the same block comes back («answer did not unblock») → brief, never a second answer
      const again = post(w.store, { ...hand('HAND-02', seed, ['reason:DEPENDENCY_WAIT', 'hand-ask:ambiguous:*'], '다시: 수행선 생사 모름 — answer did not unblock') });
      await w.tick(3);
      const briefAgain = opQueue(w.store).find(m => m.from === CHIEF && (m.refs ?? []).includes(`msg:${again}`));
      if (!briefAgain || !briefAgain.body.includes('재상신')) return fail('reraise-brief', `seed ${seed}: ${briefAgain?.body.slice(0, 160) ?? 'none'}`);
      if (replies(again).length) return fail('no-second-answer', `seed ${seed}`);
      ctx.recorder.event('sup:chief-authority', { seed, acted: r1.acted, runner: rr[0]!.id, wip: rw[0]!.id, again: briefAgain.id });
    } finally { w.close(); }
    // the same ✋ under a pack whose authority lacks runner-status → brief «beyond-authority»
    const base = parseMailQueuePack(readFileSync(shippedPackPath(), 'utf8')).pack!;
    const narrow: MailQueuePack = { ...base, answerRules: new Set([...base.answerRules].filter(r => r !== 'runner-status')) };
    const w2 = world(ctx, `auth-narrow-${seed}`, { hands: ['HAND-02'], jev, pack: narrow });
    try {
      const runner = post(w2.store, hand('HAND-02', seed + 100, ['reason:DEPENDENCY_WAIT', 'hand-ask:ambiguous:*'], 'runner PID 생사 모름 — 수행선 중복 실행 금지'));
      await w2.tick(0);
      const b = opQueue(w2.store).find(m => m.from === CHIEF && (m.refs ?? []).includes(`msg:${runner}`));
      if (!b || !b.body.includes('권한 밖')) return fail('beyond-authority-brief', `seed ${seed}: ${b?.body.slice(0, 160) ?? 'none'}`);
      if (outcomes(w2.store)) return fail('beyond-authority-no-answer', `seed ${seed}`);
    } finally { w2.close(); }
  }
  return { ok: true };
}

/** PLAN-LIMIT-NO-OP-MAIL through the writer-check door: one hand at the cap 3× in the hour with no commit → each ✋ parked
 *  (resolved with the park answer) ⊕ ONE card per ✋ to DSP · OP gets no brief for this family. */
async function scenePlanLimit(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const seat = `HAND-${70 + seed}`;
    const w = world(ctx, `plan-${seed}`, { hands: [seat], jev: () => null });
    try {
      const ids = [1, 2, 3].map(i => post(w.store, hand(seat, i, ['reason:HUMAN_DECISION', 'cause:plan-limit', 'hand-ask:auto-continue:*'], `plan-limit · auto-continue cap 10/10 · open steps: step ${i}`)));
      const r = await w.tick(0);
      const toOp = opQueue(w.store).filter(m => m.from === CHIEF);
      const cards = w.store.list('DSP', 0, 100).filter(m => (m.refs ?? []).includes('plan-limit-card'));
      const parked = ids.filter(id => w.store.listReplies(id).some(m => (m.refs ?? []).includes('hand-outcome:resolve') && m.body.includes('주차 —')));
      ctx.recorder.event('sup:chief-plan-limit', { seed, acted: r.acted, toOp: toOp.length, cards: cards.length, parked: parked.length });
      if (toOp.length) return fail('no-op-mail', `seed ${seed}: ${toOp.map(m => m.body.slice(0, 100)).join(' | ')}`);
      if (cards.length !== 3) return fail('three-steward-cards', `seed ${seed}: ${cards.length}`);
      if (parked.length !== 3) return fail('three-parked', `seed ${seed}: ${parked.length}`);
      if (opQueue(w.store).length !== 0) return fail('op-queue-empty', `seed ${seed}: ${opQueue(w.store).length}`);
    } finally { w.close(); }
  }
  return { ok: true };
}

async function sceneArrival(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = readStewardMailPolicy();
  for (const seed of seeds(ctx.seed)) {
    const base = { id: seed, from: `HAND-${seed}`, to: 'OP', kind: 'request', intent: 'decision', body: `✋ s${seed}` };
    const verdict = (refs: string[], extra: Record<string, unknown> = {}) => stewardRoute({ ...base, refs, ...extra }, policy)?.verdict ?? 'none';
    const fixed = verdict([`block:b${seed}`, 'reason:HUMAN_DECISION', 'cause:plan-limit']);
    const money = verdict([`block:b${seed}`, 'reason:HUMAN_DECISION', 'cause:plan-limit', 'category:money']);
    // A ✋ with no fixed cause/reason in steward-mail-queue.yaml still wakes OP; OWNER_UNKNOWN & DEPENDENCY_WAIT have fixed answers.
    const noCause = verdict([`block:b${seed}`, 'reason:SCOPE_CONFLICT']);
    // COS 문: a ✋ whose REASON has a fixed answer in the pack (dependency-wait · owner-unknown) rides record-only like a fixed cause
    const depWait = verdict([`block:b${seed}`, 'reason:DEPENDENCY_WAIT']);
    const ownerUnknown = verdict([`block:b${seed}`, 'reason:OWNER_UNKNOWN']);
    const crown = verdict([], { crownDirective: 'CEO' });
    ctx.recorder.event('sup:chief-arrival', { seed, fixed, money, noCause, depWait, ownerUnknown, crown });
    if (fixed !== 'record-only') return fail('fixed-cause-record', `seed ${seed}: ${fixed}`);
    if (money !== 'wake-now') return fail('money-wakes', `seed ${seed}: ${money}`);
    if (noCause !== 'wake-now') return fail('no-cause-wakes', `seed ${seed}: ${noCause}`);
    if (depWait !== 'record-only') return fail('fixed-reason-record', `seed ${seed}: ${depWait}`);
    if (ownerUnknown !== 'record-only') return fail('owner-unknown-record', `seed ${seed}: ${ownerUnknown}`);
    if (crown !== 'wake-now') return fail('crown-wakes', `seed ${seed}: ${crown}`);
  }
  return { ok: true };
}

async function sceneCrown(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const calls = { n: 0 };
    const w = world(ctx, `crown-${seed}`, { hands: [], jev: () => null, recommend: crownModel(calls) });
    try {
      const r = busPost(w.stateRoot, { type: 'ceo-request', from: 'CEO', body: `s${seed} OP 비서실장 바로 착수 — 지능 있는 루프 에이전트여야`, source: 'telegram' }, { space: 'OP', now: Date.now() - 5 * MIN });
      const busId = r.kind === 'posted' ? r.entry.id : '';
      const crownMail = post(w.store, { from: 'OP', to: 'OP', kind: 'request', crownDirective: 'CEO', body: `s${seed} CEO 원문` });
      await w.tick(0);
      // CROWN-DIGEST-TO-BUS: the 소화 초안 is ONE approval card on the decision ledger (OP approves · the bus gets it only then)
      const drafts = crownCards(w.stateRoot);
      if (drafts.length !== 1 || JSON.stringify(drafts[0]!.map(i => i.sourceId)) !== JSON.stringify([busId]) || drafts[0]![0]!.kind !== 'decision') return fail('one-draft', `seed ${seed}: ${JSON.stringify(drafts)}`);
      await w.tick(3);
      if (crownCards(w.stateRoot).length !== 1 || calls.n !== 1) return fail('no-second-draft', `seed ${seed}: cards ${crownCards(w.stateRoot).length} · model ${calls.n}`);
      if (!opQueue(w.store).some(m => m.id === crownMail)) return fail('crown-mail-stays', `seed ${seed}`);
      const forced = proxyAck(w.store, { recipient: 'OP', ids: [crownMail], by: CHIEF, rule: 'test', stateRoot: w.stateRoot });
      if (forced.closed.length || !forced.refused[0]?.why.includes('crown')) return fail('door-refuses-crown', `seed ${seed}: ${JSON.stringify(forced)}`);
      ctx.recorder.event('sup:chief-crown', { seed, draft: busId });
    } finally { w.close(); }
  }
  return { ok: true };
}

/** COS-BATCH-OP-INBOUND (대표 11-30 08:0x «eln OP 에 노출되면 메시지 관리 보람이 없다»): 30 CEO originals on OP's bus, 25 already
 *  cited by a decision / commitment ⊕ 1 from the Claude OP's own conversation → ONE digest approval card (decision ledger ·
 *  CROWN-DIGEST-TO-BUS) listing the 5 left · 10 decisions → ONE «결정 대기 10» card · COS→OP mail 1 this hour · with 6 already sent
 *  this hour nothing more goes out (the decisions wait). */
async function sceneBatch(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, `batch-${seed}`, { hands: [], jev: () => null, recommend: crownModel({ n: 0 }) });
    try {
      const at = Date.now() - 30 * MIN;
      const ids: string[] = [];
      for (let i = 0; i < 30; i++) { const r = busPost(w.stateRoot, { type: 'ceo-request', from: 'CEO', body: `s${seed} 원문 ${i} 번째 지시 — 항목 ${i * 7 + seed}`, source: 'telegram' }, { space: 'OP', now: at + i * 1000 }); if (r.kind === 'posted') ids.push(r.entry.id); }
      for (let i = 0; i < 25; i++) busPost(w.stateRoot, { type: i % 2 ? 'decision' : 'commitment', from: 'OP', body: `s${seed} 결정 ${i}`, refs: [`bus:${ids[i]}`], ...(i % 2 ? {} : { owner: 'TC', doneWhen: '착지' }) }, { space: 'OP', now: at + 40_000 + i * 1000 });
      busPost(w.stateRoot, { type: 'ceo-request', from: 'CEO', body: `s${seed} Claude OP 대화의 원문 — 이미 그 자리가 소화`, source: 'claude-code' }, { space: 'OP', now: at + 90_000 });
      const decisions = Array.from({ length: 10 }, (_, i) => post(w.store, { from: `HAND-${40 + i}`, to: 'OP', kind: 'request', intent: 'request', refs: [`reason:${['BUDGET', 'SECURITY'][i % 2]}`], body: `s${seed} 결정 필요 ${i}: 유료 VM · 키` }));
      await w.tick(0);
      const fromCos = opQueue(w.store).filter(m => m.from === 'COS');
      const digests = crownCards(w.stateRoot);
      const briefs = fromCos.filter(m => (m.refs ?? []).includes('steward-mail:brief'));
      ctx.recorder.event('sup:chief-batch', { seed, cos: fromCos.length, digests: digests.length, briefs: briefs.length });
      if (digests.length !== 1) return fail('one-digest-card', `seed ${seed}: ${digests.length}`);
      const drafted = digests[0]!.map(i => i.sourceId);
      if (JSON.stringify(drafted) !== JSON.stringify(ids.slice(25)) || digests[0]!.some(i => i.sourceText.includes('Claude OP 대화의 원문'))) return fail('digest-five-undecided', `seed ${seed}: ${JSON.stringify(drafted)}`);
      if (briefs.length !== 1 || !briefs[0]!.body.includes('결정 대기 10건')) return fail('one-decision-card', `seed ${seed}: ${briefs.length} ${briefs[0]?.body.slice(0, 80) ?? ''}`);
      if (decisions.some(id => opQueue(w.store).some(m => m.id === id))) return fail('decisions-folded-into-card', `seed ${seed}`);
      if (fromCos.length !== 1) return fail('cos-one-mail', `seed ${seed}: ${fromCos.length}`);
      // the KPI is read at observe: the next tick sees this tick's card (and sends nothing new · no second digest)
      const r2 = await w.tick(3);
      if (r2.acted.length || opQueue(w.store).filter(m => m.from === 'COS').length !== 1 || crownCards(w.stateRoot).length !== 1) return fail('second-tick-quiet', `seed ${seed}: ${JSON.stringify(r2.acted)}`);
      const kpi = (JSON.parse(readFileSync(join(w.stateRoot, 'loop-agents', ID, 'mail-queue.json'), 'utf8')) as { kpi: { opInboundFromCosPerHour: number } }).kpi.opInboundFromCosPerHour;
      if (kpi !== 1) return fail('kpi-inbound-1', `seed ${seed}: ${kpi}`);
    } finally { w.close(); }
    // the hourly cap: 6 mails from COS to OP already this hour → this tick's decisions wait (no 7th mail · originals stay)
    const w2 = world(ctx, `batch-cap-${seed}`, { hands: [], jev: () => null });
    try {
      for (let i = 0; i < 6; i++) post(w2.store, { from: 'COS', to: 'OP', kind: 'info', intent: 'info', refs: ['steward-mail:card'], body: `s${seed} 앞선 카드 ${i}` });
      const d = post(w2.store, { from: 'HAND-40', to: 'OP', kind: 'request', intent: 'request', refs: ['reason:BUDGET'], body: `s${seed} 결정 필요: 유료 VM` });
      const r = await w2.tick(0);
      const cos = opQueue(w2.store).filter(m => m.from === 'COS').length;
      if (cos !== 6 || !opQueue(w2.store).some(m => m.id === d) || r.failed.length) return fail('cap-holds', `seed ${seed}: cos ${cos} · failed ${JSON.stringify(r.failed)}`);
    } finally { w2.close(); }
  }
  return { ok: true };
}

async function sceneOwners(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const a = accountability(REPO);
  const row = (k: string) => a.kpis.find(x => x.kpi === k);
  for (const seed of seeds(ctx.seed)) {
    for (const k of ['op_queue_depth', 'op_inbound_decision_ratio', 'auto_closed_share', 'op_wakes_per_hour', 'block_auto_answer_share']) {
      if (JSON.stringify(row(k)?.owners) !== '["steward-mail"]') return fail(`owner-${k}`, `seed ${seed}: ${JSON.stringify(row(k))}`);
    }
    const det = a.detectors.find(d => d.graph === 'steward-mail');
    if (!det || det.owner !== 'steward-mail' || !det.ok) return fail('detector-owner', `seed ${seed}: ${JSON.stringify(det)}`);
    if (a.duplicateOwnerKpis.length) return fail('no-duplicate-owner', `seed ${seed}: ${JSON.stringify(a.duplicateOwnerKpis)}`);
    const shown = ownerLabels(readAgents(REPO))('steward-mail');
    if (shown !== 'COS(steward-mail)') return fail('owner-shown-cos', `seed ${seed}: ${shown}`);
    ctx.recorder.event('sup:chief-owners', { seed, unowned: a.unownedKpis.length });
  }
  return { ok: true };
}

async function sceneCosAlias(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const words: Record<string, string> = { runner: 'runner-status' };
  const jev: Jev = (b) => ({ word: b.includes('수행선') ? words.runner! : 'info', p: 0.9 });
  for (const seed of seeds(ctx.seed)) {
    // the address book: a tab's post to the old address · to loop:steward-mail → COS (the one box the agent answers from)
    const bookRoot = join(ctx.universeRoot, `cos-book-${seed}`); mkdirSync(bookRoot, { recursive: true });
    const booked = new MsgStore(join(bookRoot, 'm.db'), { addressBook: readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]) });
    try {
      const old = booked.post({ from: 'TC', to: OLD_CHIEF, kind: 'request', body: `s${seed} 비서실장, runner 생사?` }, { dedupe: false });
      const loopAddr = booked.post({ from: 'UX', to: 'loop:steward-mail', kind: 'request', body: `s${seed} 대기열 어때?` }, { dedupe: false });
      if (old.to !== 'COS' || !(old.refs ?? []).includes('forwarded-from:STEWARD-MAIL')) return fail('old-address-reaches-cos', `seed ${seed}: ${old.to} ${JSON.stringify(old.refs)}`);
      if (loopAddr.to !== 'COS') return fail('loop-address-is-cos', `seed ${seed}: ${loopAddr.to}`);
    } finally { booked.close(); }
    const w = world(ctx, `cos-${seed}`, { hands: ['HAND-02'], jev });
    try {
      // a brief the agent wrote before the rename (from STEWARD-MAIL) still waits in OP's queue
      const oldBrief = post(w.store, { from: OLD_CHIEF, to: 'OP', kind: 'request', intent: 'decision', refs: ['steward-mail:brief', `msg:${9000 + seed}`], body: `[STEWARD-MAIL · 비서실장 · 결정 1건] s${seed} 옛 요약` });
      const info = post(w.store, { from: 'HAND-02', to: 'OP', kind: 'status', intent: 'info', body: `s${seed} 진행: 칸 C-1 시험 통과` });
      const runner = post(w.store, hand('HAND-02', seed, ['reason:DEPENDENCY_WAIT', 'hand-ask:ambiguous:*'], 'runner 호스트·PID 생사 모름 — 수행선 중복 실행 금지'));
      await w.tick(0);
      const q = opQueue(w.store);
      if (!q.some(m => m.id === oldBrief)) return fail('old-brief-stays-for-op', `seed ${seed}: ${q.map(m => `${m.id}:${m.from}`).join(',')}`);
      if (w.store.listReplies(oldBrief).length || handledBy(w.stateRoot, oldBrief)) return fail('old-brief-not-triaged', `seed ${seed}`);
      const rr = w.store.listReplies(runner).filter(m => (m.refs ?? []).includes('hand-outcome:resolve'));
      if (rr.length !== 1 || !rr[0]!.body.includes('[COS · 비서실장 · 규칙 runner-status]')) return fail('answer-from-cos', `seed ${seed}: ${rr.map(m => m.body.slice(0, 120)).join(' | ')}`);
      if (q.some(m => m.from === OLD_CHIEF && m.id !== oldBrief)) return fail('no-new-mail-from-old-address', `seed ${seed}`);
      const folded = handledBy(w.stateRoot, info);
      if (!folded || folded.by !== 'COS') return fail('handled-by-cos', `seed ${seed}: ${JSON.stringify(folded)}`);
      // a proxy-ack row written under the old address (before the rename) still reads back and undoes
      const legacy = post(w.store, { from: 'HAND-02', to: 'OP', kind: 'status', intent: 'info', body: `s${seed} 옛 소식` });
      const c = proxyAck(w.store, { recipient: 'OP', ids: [legacy], by: OLD_CHIEF, rule: 'fold', stateRoot: w.stateRoot });
      const row = handledBy(w.stateRoot, legacy);
      if (c.closed.length !== 1 || row?.by !== 'STEWARD-MAIL') return fail('legacy-row-reads', `seed ${seed}: ${JSON.stringify(row)}`);
      if (!undoProxyAck(w.store, row) || !opQueue(w.store).some(m => m.id === legacy)) return fail('legacy-row-undoes', `seed ${seed}`);
      ctx.recorder.event('sup:chief-cos-alias', { seed, oldBrief, answer: rr[0]!.id, folded: folded.rule });
    } finally { w.close(); }
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'SUP-CHIEF-55', title: 'OP queue 55 (info 35 · plan-limit ✋ 4 · decisions 9 · requests 7) → 8 briefs ⊕ 1 card ⊕ CEO untouched · 4 ✋ resolved · Jev 5 · next tick quiet', run: ctx => scene55(ctx, false) },
  { id: 'SUP-CHIEF-JEV-DOWN', title: 'Jev down → every ✋ without a cause climbs (conservative) · plan-limit still answered · same totals', run: ctx => scene55(ctx, true) },
  { id: 'SUP-CHIEF-AUTHORITY', title: 'runner-status → run-supervisor answer · work-refusal → A-release · re-raise → brief · beyond authority → brief', run: sceneAuthority },
  { id: 'SUP-CHIEF-PLAN-LIMIT', title: 'PLAN-LIMIT-NO-OP-MAIL via the writer-check door: cap 3× in the hour with no commit → 3 ✋ parked ⊕ 3 cards to DSP · OP queue 0', run: scenePlanLimit },
  { id: 'SUP-CHIEF-ARRIVAL', title: '211-line exception: fixed-cause ✋ record-only at arrival · money ✋ · no-cause ✋ · CEO still wake', run: sceneArrival },
  { id: 'SUP-CHIEF-CROWN', title: 'ceo-request → one 소화 초안 approval card (decision ledger) · no second · proxy-ack refuses CEO', run: sceneCrown },
  { id: 'SUP-CHIEF-BATCH', title: 'COS-BATCH-OP-INBOUND: CEO originals 30 (25 decided · 1 claude-code) → one digest card of 5 · decisions 10 → one card · COS→OP mail 1 · cap 6/h holds', run: sceneBatch },
  { id: 'SUP-CHIEF-OWNERS', title: 'eln loop owners: five KPIs → steward-mail · detector owned · no double owner · shown COS(steward-mail)', run: sceneOwners },
  { id: 'SUP-CHIEF-COS-ALIAS', title: 'COS-RENAME: old STEWARD-MAIL · loop:steward-mail → COS · old brief never triaged · answer from COS · legacy handled-by row reads back', run: sceneCosAlias },
];
