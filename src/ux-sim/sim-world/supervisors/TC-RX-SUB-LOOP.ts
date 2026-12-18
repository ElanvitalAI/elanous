// TC-RX-SUB-LOOP — TC 처방 → 하위 조율자 행동 → verify 고리(TC-RX-SUB-READER 조각 1 · 내부 문서 `TC-SUPER-ELAN` §4.9).
// 대표 12-17 «TC 는 서브 조율자를 거느리므로 설계가 잘되어야 · 시뮬레이션 월드에서 엣지 시나리오까지». No shadow mode.
// The REAL path on a temp universe: the shipped TC organ tick (observeCoordinatorOrgan · shipped tc-stage-jam.yaml) writes the row →
// the shipped hook (rx-sub-hook subRxTick — the same call the butler's tick door makes first · shipped rx-levers.yaml ⊕
// coordinator-authority.yaml) pulls the shipped butler lever (rx-levers-live judge-evidence-rerequest) on the butler's own last queue
// (last-tick.json · kit/judge-queue rows) → one receipt-supply request to DSP → the TC sweep verifies on its KPI.
// Fakes: the stage facts (the doctor's numbers) · the clock · the mail ports (recorded). Literal expectations (OPS-RULES 11).
//   BASIC      — judge jam → Rx → butler re-requests the evidence cells (oldest first) → facts recover → verified
//   LADDER     — the lever was pulled but the queue stays old → due passes → TC → OP
//   TORN       — the TC ledger has a torn line → one incident line (once a day) · lever 0 · butler state untouched
//   NO-AUTH    — the table maps the cause to a decision the butler does not own → handed to TC · lever 0
//   NO-LEVER   — GATE-DESK owes a pregate row and its body has not wired the lever → handed to TC (never silently ignored)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveLevers } from '../../../kit/elan-organ/rx-levers-live.js';
import { loadRxLeverPolicy, subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-17T05:00:00.000Z'); // 14:00 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const T = { lands_per_hour: 30, greens_per_hour: 10 };
const JAM = { greens_per_hour: 1, judge_queue_median_wait: 410 };      // 12-17 13:2x live numbers
const OK = { greens_per_hour: 10, judge_queue_median_wait: 120 };
const PREGATE = { pregate_waiting: 9, pregate_desk_steady: 0 };
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

function universe(ctx: SimWorldScenarioContext, name: string) {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const mails: string[] = [];
  const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: (to, _f, body) => { mails.push(`${to}: ${body.slice(0, 60)}`); return true; } };
  // the butler's own last queue (12-17 shape): two evidence-lane cells (an owner must bring a receipt) ⊕ one signable cell
  const home = join(root, 'loop-agents', 'judge-butler'); mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: at(-2).toISOString(), queue: [
    { cell: 'EV-NEW', lane: 'evidence', reason: 'missing', why: 'Complete sim', since: at(-60).toISOString() },
    { cell: 'SIGN-A', lane: 'butler', reason: 'signable', why: 'same-head receipt', since: at(-400).toISOString() },
    { cell: 'EV-OLD', lane: 'evidence', reason: 'sign-refused', why: 'Complete review_core', since: at(-500).toISOString() }] }));
  const posts: string[] = [];
  const levers = liveLevers('JUDGE-BUTLER', root, (key, to, body) => { posts.push(`${key} → ${to}: ${body}`); });
  const tc = (min: number, facts: Record<string, number>) => observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: at(min), actPort: false, mail,
    stageFacts: () => ({ facts, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({}) });
  const rows = () => readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.includes(':stage-jam:'));
  return { root, home, mail, mails, tc, rows, posts, levers };
}

async function basic(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'basic');
  const o1 = await u.tc(0, JAM);
  if (o1.stageJam?.result !== 'written' || u.rows()[0]?.actor !== 'JUDGE-BUTLER') return fail('BASIC: TC writes one judge row to JUDGE-BUTLER', o1.stageJam);
  const id = u.rows()[0]!.id;
  const h = subRxTick({ stateRoot: u.root, actor: 'JUDGE-BUTLER', now: at(1), levers: u.levers });
  if (h.pulled.length !== 1 || h.pulled[0]!.lever !== 'judge-evidence-rerequest' || h.handedUp.length || h.incidents.length) return fail('BASIC: the butler pulls judge-evidence-rerequest once', h);
  if (u.rows()[0]?.status !== 'done') return fail('BASIC: the row is closed done by the butler', u.rows()[0]);
  if (u.posts.length !== 1 || !u.posts[0]!.startsWith(`rx-lever:${id} → DSP: [JUDGE-BUTLER · 증거 재요청`) || !u.posts[0]!.includes('칸 2개(오래된 순): EV-OLD (sign-refused')
    || u.posts[0]!.indexOf('EV-OLD') > u.posts[0]!.indexOf('EV-NEW') || u.posts[0]!.includes('SIGN-A')) return fail('BASIC: one receipt-supply request to DSP — evidence cells only, oldest first', u.posts);
  // the next butler tick: nothing owed → no second pull, no second mail
  if (subRxTick({ stateRoot: u.root, actor: 'JUDGE-BUTLER', now: at(11), levers: u.levers }).pulled.length || u.posts.length !== 1) return fail('BASIC: one pull per row', u.posts);
  await u.tc(20, OK);
  if (u.rows()[0]?.status !== 'verified') return fail('BASIC: TC sweep verifies on the recovered KPI', u.rows()[0]);
  ctx.recorder.event('rx-sub-basic', { pulled: h.pulled, post: u.posts[0]?.slice(0, 200), status: u.rows()[0]?.status });
  return null;
}

async function ladder(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'ladder');
  await u.tc(0, JAM);
  subRxTick({ stateRoot: u.root, actor: 'JUDGE-BUTLER', now: at(1), levers: u.levers });
  const handoff = loadElanLedgerPolicy().rx.handoffDueMin;
  await u.tc(30, JAM);
  if (u.rows()[0]?.status !== 'done') return fail('LADDER: inside the due the done row waits for its verify', u.rows()[0]);
  await u.tc(61, JAM);
  if (u.rows()[0]?.actor !== 'TC' || u.rows()[0]?.status !== 'handoff') return fail('LADDER: due passed with the queue still old → TC', u.rows()[0]);
  await u.tc(61 + handoff + 1, JAM);
  if (u.rows()[0]?.actor !== 'OP') return fail('LADDER: TC missed too → OP (ledger V9 tail)', u.rows()[0]);
  ctx.recorder.event('rx-sub-ladder', { actor: u.rows()[0]?.actor, why: u.rows()[0]?.why });
  return null;
}

async function torn(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'torn');
  await u.tc(0, JAM);
  appendFileSync(prescriptionsPath(u.root, 'tc'), '{"id":"tc:stage-jam:judge:judge-queue-jam@torn\n');
  const h1 = subRxTick({ stateRoot: u.root, actor: 'JUDGE-BUTLER', now: at(1), levers: u.levers });
  const h2 = subRxTick({ stateRoot: u.root, actor: 'JUDGE-BUTLER', now: at(11), levers: u.levers });
  if (h1.pulled.length || h2.pulled.length || h1.handedUp.length) return fail('TORN: act 0 on a torn ledger', { h1, h2 });
  if (h1.incidents.length !== 1 || h1.incidents[0]!.organ !== 'tc') return fail('TORN: one incident for the tc ledger', h1.incidents);
  const file = join(u.root, 'elan', 'organs', 'tc', 'rx-read-incidents.jsonl');
  const lines = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  if (lines.length !== 1) return fail('TORN: one incident line a day (not one per tick)', lines);
  if (u.posts.length) return fail('TORN: no request mail on a torn ledger', u.posts);
  ctx.recorder.event('rx-sub-torn', { incident: lines[0] });
  return null;
}

async function noAuthority(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'no-auth');
  await u.tc(0, JAM);
  const shipped = loadRxLeverPolicy();
  // a table that grants the butler a decision it does not own (land-repair is TRAIN-MANAGER's in the shipped authority file)
  const policy = { ...shipped, levers: { ...shipped.levers, 'JUDGE-BUTLER': { 'judge-queue-jam': { lever: 'judge-evidence-rerequest', authority: 'land-repair' } } } };
  const h = subRxTick({ stateRoot: u.root, actor: 'JUDGE-BUTLER', now: at(1), levers: u.levers, policy });
  if (h.pulled.length || h.handedUp.length !== 1 || h.handedUp[0]!.to !== 'TC' || !h.handedUp[0]!.why.includes('no authority')) return fail('NO-AUTH: handed to TC with the reason · lever 0', h);
  if (u.rows()[0]?.actor !== 'TC' || u.rows()[0]?.status !== 'handoff') return fail('NO-AUTH: the row now belongs to TC', u.rows()[0]);
  if (u.posts.length) return fail('NO-AUTH: no request mail without authority', u.posts);
  ctx.recorder.event('rx-sub-no-auth', { handedUp: h.handedUp });
  return null;
}

async function noLever(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'no-lever');
  await u.tc(0, PREGATE);
  if (u.rows()[0]?.actor !== 'GATE-DESK') return fail('NO-LEVER: TC writes the pregate row to GATE-DESK', u.rows());
  // GATE-DESK has a lever since 12-18 (gate-room-request) — a body that has not wired it hands the row up (never ignored)
  const h = subRxTick({ stateRoot: u.root, actor: 'GATE-DESK', now: at(1), levers: {} });
  if (h.handedUp.length !== 1 || h.handedUp[0]!.to !== 'TC' || !h.handedUp[0]!.why.includes('not wired')) return fail('NO-LEVER: handed to TC (never ignored)', h);
  // a sub with no row of its own (DSP) — the hook touches nothing
  const d = subRxTick({ stateRoot: u.root, actor: 'DSP', now: at(1), levers: {} });
  if (d.pulled.length || d.handedUp.length) return fail('NO-LEVER: an ungoverned actor is not this hook\'s', d);
  ctx.recorder.event('rx-sub-no-lever', { handedUp: h.handedUp });
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const s of [basic, ladder, torn, noAuthority, noLever]) { const r = await s(ctx); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TC-RX-SUB-LOOP', title: 'TC 처방 → 하위 조율자 지렛대 → verify — 기본 · 사다리 · 원장 깨짐 · 권한 없음 · 지렛대 없음', run: scene },
];
