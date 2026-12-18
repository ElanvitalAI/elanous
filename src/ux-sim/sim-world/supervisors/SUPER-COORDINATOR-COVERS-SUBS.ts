// SUPER-COORDINATOR-COVERS-SUBS — 슈퍼 조율자가 서브 조율자 일까지 끝까지 덮는다 (대표 12-18 02:1x «수호자는 RES 를 써도 되지만 끝까지
// 책임 · RES 가 안 되면 스스로. TC 도 마찬가지»). No shadow mode: the shipped cover step (superCoverTick) on a temp universe writes the
// real super ledger (self-breach/<SUPER>.jsonl) · undo files; the shipped TC sub watch (subWatchStep) writes the real tc Rx ledger with the
// super-first succession; the shipped tick door (subRxAtDoor) runs the cover hook last. Fakes: the facts (liaison up · liveness · the
// sub's own ledgers) and the doors (relaunch · levers · card) — recorded. Replays 12-17 live:
//   GATE-STALL   GATE-DESK silent → TC waits cover_after_min → relaunches itself → GATE-DESK ticks → case closed «by super»
//   TM-NO-TARGET TRAIN-MANAGER escalated, every own lever refused this hour → TC pulls none → ONE card «슈퍼가 할 수 없는 것» to OP →
//                the real tc row closes «carded» (the due sweep never re-escalates it via COS) → its absence is no recovery (the case
//                stays open · no resolution) → an OP decision joins its outcome → a tick that cannot read the evidence keeps it open
//                (r1c) → the next readable tick closes it «by card»
//   RES-SILENT   RES owes host-heal past due → GUARDIAN pulls its own direct lever at once → the row leaves RES → closed «by super»
//   UNMEASURED   no tick · torn sub ledger · torn owed ledger → act 0, no case
//   SUCCESSION   the shipped sub watch: a GATE-DESK stall row to RUN-DOCTOR names TC first (liaison up), then COS → OP — never past TC
//   RECURSION    TC itself silent → the OP layer (runner COS) relaunches · refused → card to OP (Director box)
//   DOOR         the shipped tick door: subRxAtDoor → superCover summary · super-cover-last.json · one printed line · fail-open on throw
//   SHARED-CAP   (#47630 r1 must 1) TC's cover spends the last allowed pull of a TRAIN-MANAGER lever → the sub's own-breach door AND the
//                TC-row hook refuse the same lever this hour (one usage over every path · the shipped lever log)
//   RX-REFUSED   (#47630 r1 must 2) the TC-row hook's pull of land-order-pin failed this hour → TC's cover skips it (refused) and pulls
//                the next lever — the refusal memory reads both logs
//   NOTE-FAIL    (r1b must 2) the shared usage write fails → the cover pulls nothing · the sub's own door keeps exactly its cap
//   CARD-RACE    (r1b must 3) the sweep hands the row to COS after the cover read it → the stale «carded» is refused (compare-and-set
//                under the ledger lock the sweep shares) · a fresh card closes it and the sweep leaves it
//   MUTANT       a cover without the refusal memory pulls a refused lever (TM-NO-TARGET would go RED)
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRx, cardRx, cardedRxState, loadElanLedgerPolicy, readRx, resolveCardedRx, rxPath, rxRow, sweepRxFile } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import type { OwedRx } from '../../../kit/elan-organ/rx-actor.js';
import { rxDoorLine, subRxAtDoor } from '../../../kit/elan-organ/rx-levers-live.js';
import { rxLogPulls, selfBreachTick, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import { subRxTick, type RxLeverPolicy } from '../../../kit/elan-organ/rx-sub-hook.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadStageJamPolicy } from '../../../kit/elan-organ/stage-jam.js';
import { subWatchStep } from '../../../kit/elan-organ/subcoord-watch.js';
import { liveNotePull, liveSubLeverHour, loadSuperCoverPolicy, superCoverTick, type CoverPorts, type CoverRow } from '../../../kit/elan-organ/super-cover.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-17T12:46:00.000Z'); // 21:46 KST — the GATE-DESK stall of 12-17
const at = (min: number) => new Date(T0 + min * 60_000);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const root = (ctx: SimWorldScenarioContext, name: string): string => { const r = join(ctx.universeRoot, name); mkdirSync(r, { recursive: true }); return r; };
const results = (r: string, sup: string): string[] => existsSync(selfBreachLogPath(r, sup))
  ? readFileSync(selfBreachLogPath(r, sup), 'utf8').split('\n').filter(Boolean).map(l => (JSON.parse(l) as CoverRow).result) : [];
const owed = (id: string, actor: string, kpi: string, due: Date, elan: string): OwedRx =>
  ({ kind: 'rx', id, elan, kpi, symptom: 's', actor, door: 'd', due: due.toISOString(), verify: `${kpi} <= 0`, succession: [], step: 0, status: 'open', at: at(0).toISOString(), organ: 'tc' }) as OwedRx;
const UPS: Readonly<Record<string, string>> = { 'TRAIN-MANAGER': 'TC', 'GATE-DESK': 'TC', 'REVIEW-LOOP': 'TC', 'JUDGE-BUTLER': 'TC', UX: 'TC', 'STOCK-OPS': 'GUARDIAN', TC: 'OP', GUARDIAN: 'OP', COS: 'OP' };

function world(over: Partial<CoverPorts> = {}, stateRoot?: string) {
  const s = { stalled: {} as Record<string, boolean | null>, escalated: {} as Record<string, string | null>, owed: {} as Record<string, OwedRx[] | null>, delegate: [] as OwedRx[],
    refused: {} as Record<string, string>, relaunchOk: true, relaunched: [] as string[], cards: [] as Array<{ to: string; body: string; key: string }>, pulled: [] as string[], direct: [] as string[] };
  const lever = (id: string): SelfLever => ({ snapshot: () => ({ id }), pull: () => { s.pulled.push(id); return { ok: true, why: `${id} pulled` }; } });
  const ports: CoverPorts = {
    subs: sup => Object.entries(UPS).filter(([, u]) => u === sup).map(([k]) => k),
    stalled: sub => (sub in s.stalled ? s.stalled[sub]! : false),
    escalatedAt: sub => { if (s.escalated[sub] === 'TORN') throw new Error('torn'); return s.escalated[sub] ?? null; },
    owedBy: a => (a in s.owed ? s.owed[a]! : []),
    delegateRows: () => s.delegate,
    flow: () => ({ kpi: 'lands_per_hour', dir: 'at_least', value: 14, target: 30 }),
    subLevers: sub => (sub === 'TRAIN-MANAGER' ? ['land-order-pin', 'land-repair-lane'].map(id => ({ id, authority: { owner: 'TRAIN-MANAGER', perHourMax: 4, undo: 'u' }, lever: lever(id) })) : []),
    subLeverHour: (sub, l) => ({ refused: s.refused[`${sub}:${l}`] ?? null, pulls: 0 }),
    notePull: () => {},
    relaunch: sub => { s.relaunched.push(sub); return s.relaunchOk ? { ok: true, why: 'queued' } : { ok: false, why: 'not registered · retired · or already queued this minute' }; },
    direct: l => (l === 'host-tailnet-reup' ? (rx => { s.direct.push(rx.id); return { ok: true, why: 'tailscale down ⊕ up over LAN' }; }) : null),
    authority: organ => (organ === 'guardian' ? { owner: 'GUARDIAN', perHourMax: 4, undo: 'u' } : null),
    card: (to, _from, key, body) => { if (!s.cards.some(c => c.key === key)) s.cards.push({ to, body, key }); return true; },
    upOf: a => UPS[a] ?? null,
    // the shipped ledger doors on the temp universe (no shadow): carded close ⊕ resolution join
    cardRow: (rx, where, c) => (stateRoot ? cardRx(stateRoot, where.family, where.vars, { rx: rx.id, ...c }, at(0)) !== null : false),
    cardPending: (id, where) => { if (!stateRoot) return true; const st = cardedRxState(stateRoot, where.family, where.vars, id); return st ? st.pending : null; },
    ...over,
  };
  return { s, ports };
}

function gateStall(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'gate-stall'); const w = world(); w.s.stalled['GATE-DESK'] = true;
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: P });
  if (w.s.relaunched.length) return fail('GATE-STALL: inside cover_after_min the super waits', w.s);
  superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin + 1), ports: w.ports, policy: P });
  if (w.s.relaunched.join() !== 'GATE-DESK') return fail('GATE-STALL: TC relaunched GATE-DESK itself', w.s);
  w.s.stalled['GATE-DESK'] = false;
  const x = superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin + 4), ports: w.ports, policy: P });
  if (JSON.stringify(x.closed) !== JSON.stringify([{ case: 'stalled:GATE-DESK', by: 'super' }])) return fail('GATE-STALL: closed by super', x);
  if (results(r, 'TC').join() !== 'cover-open,cover-pulled,cover-closed') return fail('GATE-STALL: the ledger shows open → pulled → closed', results(r, 'TC'));
  return null;
}

function tmNoTarget(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>, mutant = false): SimWorldScenarioOutcome | null {
  const r = root(ctx, mutant ? 'tm-mutant' : 'tm-no-target');
  const w = world(mutant ? { subLeverHour: () => ({ refused: null, pulls: 0 }) } : {}, r);
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  // the real escalation row in the tc ledger (what the own-breach door writes · actor TC · succession COS → OP)
  const ledger = loadElanLedgerPolicy(); const file = rxPath(r, 'organ', { organ: 'tc' }, ledger); const rid = 'tc:self-breach:train-manager:lands_per_hour@2026-12-17T12';
  appendRx(file, [rxRow({ id: rid, elan: 'train-manager', kpi: 'lands_per_hour', symptom: 'lands 14 (>=30) · no own lever left', actor: 'TC', door: 'stage lever above', due: at(30).toISOString(), verify: 'lands_per_hour >= 30', succession: ['COS', 'OP'] }, at(0), ledger)], () => ({ organ: 'tc', owner: 'TC' }));
  w.s.owed.TC = [owed(rid, 'TC', 'lands_per_hour', at(30), 'train-manager')];
  w.s.refused['TRAIN-MANAGER:land-order-pin'] = 'no lane to order — slot hogs 0'; w.s.refused['TRAIN-MANAGER:land-repair-lane'] = 'nothing for the repair lane';
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: P });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin + 1), ports: w.ports, policy: P });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin * 3), ports: w.ports, policy: P });
  if (w.s.pulled.length) return fail('TM-NO-TARGET: a lever the sub was refused this hour is never pulled by the super', w.s.pulled);
  if (w.s.cards.length !== 1 || w.s.cards[0]!.to !== 'OP' || !w.s.cards[0]!.body.includes('슈퍼가 할 수 없는 것: land-order-pin: TRAIN-MANAGER was refused this hour')) return fail('TM-NO-TARGET: ONE card to OP naming what TC cannot do', w.s.cards);
  // OP 12-18: the card closed the row «carded» — the due sweep never hands it to COS (one escalation, not two)
  const carded = readRx(file).find(x => x.id === rid);
  if (carded?.status !== 'carded') return fail('TM-NO-TARGET: the row is closed «carded» by the card', carded);
  sweepRxFile(file, at(120), () => null, ledger);
  if (readRx(file).find(x => x.id === rid)?.status !== 'carded') return fail('TM-NO-TARGET: the due sweep leaves a carded row (no second escalation via COS)', readRx(file));
  // r1b must 1 (OP 12-18): «carded» is an open matter — the evidence going away (the row left TC's owed list BY the card) is no recovery:
  // no resolution is written, the case stays open
  w.s.escalated['TRAIN-MANAGER'] = null; w.s.owed.TC = [];
  const y = superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin * 4), ports: w.ports, policy: P });
  const last = () => readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { id: string; status: string; resolution?: { outcome: string } }).filter(x => x.id === rid).at(-1);
  if (last()?.status !== 'carded' || last()?.resolution || y.closed.length || !y.open.includes('breach:TRAIN-MANAGER')) return fail('TM-NO-TARGET: a carded row is never «resolved» by its own absence — no resolution, the case stays open', { row: last(), y });
  // the card's outcome (OP decision) is joined → the case closes «by card»
  resolveCardedRx(r, 'organ', { organ: 'tc' }, { rx: rid, by: 'OP', outcome: 'resolved', why: 'OP decided: land slot raised' }, at(P.coverAfterMin * 4 + 1), ledger);
  // r1c must 1: the decision is joined but this tick cannot read the evidence (a torn owed ledger) → the case stays open
  w.s.owed.TC = null;
  const blind = superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin * 4 + 2), ports: w.ports, policy: P });
  if (blind.closed.length || !blind.open.includes('breach:TRAIN-MANAGER')) return fail('TM-NO-TARGET: an unreadable evidence ledger never closes the case, even after the card decision', blind);
  w.s.owed.TC = [];
  const z = superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin * 4 + 3), ports: w.ports, policy: P });
  if (last()?.status !== 'carded' || last()?.resolution?.outcome !== 'resolved' || z.closed[0]?.by !== 'card') return fail('TM-NO-TARGET: the decision joins the row and closes the case «by card»', { row: last(), z });
  return null;
}

function resSilent(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'res-silent'); const w = world();
  const id = 'host-heal:msb1:delegate:2026-12-17';
  w.s.delegate = [owed(id, 'RES', 'host_health', at(-1), 'HOST-LIVENESS')];
  superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(0), ports: w.ports, policy: P });
  if (w.s.direct.join() !== id) return fail('RES-SILENT: GUARDIAN pulled host-tailnet-reup itself at once (the due was RES\'s window)', w.s);
  w.s.delegate = [];
  const x = superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(3), ports: w.ports, policy: P });
  if (x.closed[0]?.by !== 'super') return fail('RES-SILENT: closed by the super', x);
  return null;
}

function unmeasured(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'unmeasured'); const w = world();
  w.s.stalled['GATE-DESK'] = null; w.s.escalated['TRAIN-MANAGER'] = 'TORN'; w.s.owed.TC = null;
  for (const m of [0, P.coverAfterMin + 1]) superCoverTick({ stateRoot: r, super: 'TC', now: at(m), ports: w.ports, policy: P });
  if (results(r, 'TC').length || w.s.relaunched.length || w.s.cards.length) return fail('UNMEASURED: act 0 · no case', { rows: results(r, 'TC'), s: w.s });
  return null;
}

function succession(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'succession');
  const policy = loadStageJamPolicy('tc'); const spec = loadOrgans().flatMap(o => (o.spec && o.spec.id === 'tc' ? [o.spec] : []))[0];
  if (!policy || !spec) return fail('SUCCESSION: the shipped tc stage-jam policy and organ spec load', { policy: !!policy, spec: !!spec });
  const rxFile = prescriptionsPath(r, 'tc');
  const mail = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: (c: string) => c };
  subWatchStep({ spec, now: at(0), rxFile, policy, targets: {}, ledger: loadElanLedgerPolicy(), mail,
    ticks: { 'GATE-DESK': { ageMin: (policy.ownerStalledMaxMin ?? 30) + 10, kpiOk: true, kpiLine: null, acted: 0, live: false } },
    link: a => ({ deputy: a === 'GATE-DESK' ? 'GUARDIAN' : null, up: UPS[a] ?? null }) });
  const row = readRx(rxFile).find(x => x.id.includes(':subcoord:stalled:GATE-DESK@'));
  if (!row) return fail('SUCCESSION: the stall row is written', readRx(rxFile));
  // ORG-SUPPLY-UNDER-TC (12-18): a flow cause ends at TC — COS is no rung of the chain any more (the ledger V9 tail OP · DIRECTOR follows)
  if (row.actor !== 'RUN-DOCTOR' || row.succession[0] !== 'TC' || row.succession.includes('COS')) return fail('SUCCESSION: the reviver acts, TC (the super) is the first successor — no COS rung', row);
  return null;
}

function recursion(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>): SimWorldScenarioOutcome | null {
  if (P.supers.OP?.runner !== 'COS') return fail('RECURSION: the OP layer runs on COS\'s tick (runner)', P.supers.OP);
  const r = root(ctx, 'recursion'); const w = world(); w.s.relaunchOk = false; w.s.stalled.TC = true; w.s.stalled.COS = true;
  superCoverTick({ stateRoot: r, super: 'OP', now: at(0), ports: w.ports, policy: P });
  const x = superCoverTick({ stateRoot: r, super: 'OP', now: at(P.coverAfterMin + 1), ports: w.ports, policy: P });
  if (w.s.relaunched.join() !== 'TC' || x.carded.join() !== 'stalled:TC' || w.s.cards[0]?.to !== 'OP') return fail('RECURSION: TC silent → relaunch → refused → card to OP · the runner (COS) never covers itself', { s: w.s, x });
  return null;
}

function door(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'door'); const home = join(r, 'home');
  const none = () => ({ result: null, why: null });
  const res = { super: 'TC', open: ['stalled:GATE-DESK'], acted: [{ case: 'stalled:GATE-DESK', step: 'relaunch' as const, lever: 'relaunch', ok: true, why: 'queued' }], carded: [], closed: [], unmeasured: [], deferred: 0, incident: null };
  const s = subRxAtDoor(r, 'tc-super-agent', home, at(0), none, none, () => ({ results: [res], why: null }));
  if (!s.superCover || !existsSync(join(home, 'super-cover-last.json'))) return fail('DOOR: the summary carries superCover and the door writes super-cover-last.json', s);
  if (!/슈퍼 커버\(TC\): 열림 1 · 집행 relaunch:ok/.test(rxDoorLine(s))) return fail('DOOR: one printed line', rxDoorLine(s));
  const e = subRxAtDoor(r, 'tc-super-agent', home, at(1), none, none, () => { throw new Error('boom'); });
  if (!e.superCover?.why?.includes('boom')) return fail('DOOR: a throwing cover hook is fail-open (reported, the tick goes on)', e);
  return null;
}

const TM_LEVERS = (cap: number, calls: string[], fail: readonly string[] = []) => (sub: string) => (sub !== 'TRAIN-MANAGER' ? [] : ['land-order-pin', 'land-repair-lane'].map(id => ({
  id, authority: { owner: 'TRAIN-MANAGER', perHourMax: cap, undo: 'u' },
  lever: { snapshot: () => ({ id }), pull: () => { calls.push(id); return fail.includes(id) ? { ok: false, why: `${id}: nothing to do` } : { ok: true, why: `${id} pulled` }; } } as SelfLever })));

function sharedCap(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'shared-cap'); const calls: string[] = [];
  const w = world({ subLevers: TM_LEVERS(1, calls), subLeverHour: liveSubLeverHour(r), notePull: liveNotePull(r) }, r);
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: P });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin + 1), ports: w.ports, policy: P });
  if (calls.join() !== 'land-order-pin') return fail('SHARED-CAP: TC pulled land-order-pin (its last allowed pull this hour · cap 1)', calls);
  // the sub's own-breach door on the same lever, same hour (the shipped door · otherPulls = the shared lever log)
  let own = 0;
  const sb = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(P.coverAfterMin + 2), flow: { kpi: 'lands_per_hour', dir: 'at_least', value: 14, target: 30 },
    levers: { 'land-order-pin': { pull: () => { own += 1; return { ok: true, why: 'x' }; } } },
    policy: { actors: { 'TRAIN-MANAGER': { kpi: 'lands_per_hour', escalate: ['TC', 'COS', 'OP'], levers: [{ lever: 'land-order-pin', authority: 'land-order-pin', settleMin: 0.001 }] } } },
    authority: () => ({ owner: 'TRAIN-MANAGER', perHourMax: 1, undo: 'u' }), otherPulls: rxLogPulls(r, 'TRAIN-MANAGER'), ledger: loadElanLedgerPolicy() });
  if (own !== 0 || !sb.skipped.some(x => x.lever === 'land-order-pin' && /cap 1\/h reached/.test(x.why))) return fail('SHARED-CAP: the sub\'s own door refuses — TC spent the cap', { own, sb });
  // and the TC-row hook on the same lever
  const ledger = loadElanLedgerPolicy();
  appendRx(rxPath(r, 'organ', { organ: 'tc' }, ledger), [rxRow({ id: 'tc:stage-jam:land:land-queue-jam@2026-12-17T13:10:00.000Z', elan: 'tc', kpi: 'lands_per_hour', symptom: 'land jam', actor: 'TRAIN-MANAGER', door: 'd',
    due: at(60).toISOString(), verify: 'lands_per_hour >= 30', succession: ['TC', 'COS'] }, at(P.coverAfterMin + 2), ledger)], () => ({ organ: 'tc', owner: 'TRAIN-MANAGER' }));
  const rxPol: RxLeverPolicy = { organ: 'tc', families: ['stage-jam'], levers: { 'TRAIN-MANAGER': { 'land-queue-jam': { lever: 'land-order-pin', authority: 'land-order-pin' } } } };
  let hook = 0;
  const h = subRxTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(P.coverAfterMin + 3), organIds: ['tc'], policy: rxPol, authority: () => ({ owner: 'TRAIN-MANAGER', perHourMax: 1 }),
    levers: { 'land-order-pin': () => { hook += 1; return { ok: true, why: 'x' }; } } });
  if (hook !== 0 || h.held.length !== 1) return fail('SHARED-CAP: the TC-row hook holds the lever — the cover spent its cap', { hook, h });
  return null;
}

function rxRefused(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'rx-refused'); const ledger = loadElanLedgerPolicy();
  // the TC-row hook pulls land-order-pin on a TC row and it fails (the shipped hook writes the refusal on the lever log)
  appendRx(rxPath(r, 'organ', { organ: 'tc' }, ledger), [rxRow({ id: 'tc:stage-jam:land:land-queue-jam@2026-12-17T12:40:00.000Z', elan: 'tc', kpi: 'lands_per_hour', symptom: 'land jam', actor: 'TRAIN-MANAGER', door: 'd',
    due: at(60).toISOString(), verify: 'lands_per_hour >= 30', succession: ['TC', 'COS'] }, at(-6), ledger)], () => ({ organ: 'tc', owner: 'TRAIN-MANAGER' }));
  subRxTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(-5), organIds: ['tc'], policy: { organ: 'tc', families: ['stage-jam'], levers: { 'TRAIN-MANAGER': { 'land-queue-jam': { lever: 'land-order-pin', authority: 'land-order-pin' } } } },
    authority: () => ({ owner: 'TRAIN-MANAGER', perHourMax: 4 }), levers: { 'land-order-pin': () => ({ ok: false, why: 'no lane to order' }) } });
  const calls: string[] = [];
  const w = world({ subLevers: TM_LEVERS(4, calls), subLeverHour: liveSubLeverHour(r), notePull: liveNotePull(r) }, r);
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: P });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin + 1), ports: w.ports, policy: P });
  const skipped = readFileSync(selfBreachLogPath(r, 'TC'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as CoverRow).find(x => x.result === 'cover-skipped' && x.lever === 'land-order-pin');
  if (calls.join() !== 'land-repair-lane' || !skipped?.why?.includes('refused this hour')) return fail('RX-REFUSED: the cover skips the lever the TC-row hook was refused this hour and pulls the next one', { calls, skipped });
  return null;
}

function noteFail(ctx: SimWorldScenarioContext, P: ReturnType<typeof loadSuperCoverPolicy>): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'note-fail'); const calls: string[] = [];
  const w = world({ subLevers: TM_LEVERS(1, calls), subLeverHour: liveSubLeverHour(r), notePull: () => { throw new Error('EROFS: rx-levers log read-only'); } }, r);
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: P });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(P.coverAfterMin + 1), ports: w.ports, policy: P });
  if (calls.length) return fail('NOTE-FAIL: a pull the shared cap cannot record is never made (act 0)', calls);
  // the sub's own door still has its whole cap (nothing unseen was spent) — its pull goes through at the cap of 1
  let own = 0;
  selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(P.coverAfterMin + 2), flow: { kpi: 'lands_per_hour', dir: 'at_least', value: 14, target: 30 },
    levers: { 'land-order-pin': { pull: () => { own += 1; return { ok: true, why: 'x' }; } } },
    policy: { actors: { 'TRAIN-MANAGER': { kpi: 'lands_per_hour', escalate: ['TC', 'COS', 'OP'], levers: [{ lever: 'land-order-pin', authority: 'land-order-pin', settleMin: 0.001 }] } } },
    authority: () => ({ owner: 'TRAIN-MANAGER', perHourMax: 1, undo: 'u' }), otherPulls: rxLogPulls(r, 'TRAIN-MANAGER'), ledger: loadElanLedgerPolicy() });
  if (own !== 1) return fail('NOTE-FAIL: the hour holds exactly one pull — the sub\'s own (the cap is never exceeded)', own);
  return null;
}

function cardRace(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'card-race'); const ledger = loadElanLedgerPolicy(); const file = rxPath(r, 'organ', { organ: 'tc' }, ledger);
  const rid = 'tc:subcoord:stalled:GATE-DESK@2026-12-17T12:46:00.000Z';
  // the row as it reaches TC: RUN-DOCTOR's relaunch failed and the hand-up moved it to TC (step 1 · succession TC → COS → OP)
  const base = rxRow({ id: rid, elan: 'TC', kpi: 'subcoord_silent:GATE-DESK', symptom: 'silent', actor: 'RUN-DOCTOR', door: 'relaunch', due: at(0).toISOString(), verify: 'subcoord_silent:GATE-DESK <= 0', succession: ['TC', 'COS', 'OP'] }, at(0), ledger);
  appendRx(file, [{ ...base, actor: 'TC', step: 1, status: 'handoff', due: at(10).toISOString() }], () => ({ organ: 'tc', owner: 'TC' }));
  const seen = readRx(file).find(x => x.id === rid)!; // the cover's read (actor TC · step 0)
  sweepRxFile(file, at(30), () => null, ledger);    // meanwhile the due sweep hands it to COS
  const c = cardRx(r, 'organ', { organ: 'tc' }, { rx: rid, by: 'TC', card: 'k', to: 'OP', why: 'race', seen: { actor: seen.actor, step: seen.step } }, at(31), ledger);
  const now = readRx(file).find(x => x.id === rid);
  if (c !== null || now?.status !== 'handoff' || now.actor !== 'COS') return fail('CARD-RACE: a stale «carded» never overwrites the hand-off the sweep made after the read (compare-and-set under the ledger lock)', { c, now });
  // fresh read → carded; the sweep then leaves it
  const c2 = cardRx(r, 'organ', { organ: 'tc' }, { rx: rid, by: 'TC', card: 'k', to: 'OP', why: 'fresh', seen: { actor: now.actor, step: now.step } }, at(32), ledger);
  sweepRxFile(file, at(120), () => null, ledger);
  if (c2?.status !== 'carded' || readRx(file).find(x => x.id === rid)?.status !== 'carded') return fail('CARD-RACE: a fresh card closes it and the sweep leaves a carded row', readRx(file));
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const P = loadSuperCoverPolicy();
  for (const step of [() => gateStall(ctx, P), () => tmNoTarget(ctx, P), () => resSilent(ctx, P), () => unmeasured(ctx, P), () => succession(ctx), () => recursion(ctx, P), () => door(ctx), () => sharedCap(ctx, P), () => rxRefused(ctx, P), () => noteFail(ctx, P), () => cardRace(ctx)]) {
    const x = step(); if (x) return x;
  }
  // MUTANT: without the refusal memory the TM-NO-TARGET world pulls a refused lever — the scene above must be RED for it
  if (tmNoTarget(ctx, P, true) === null) return fail('MUTANT: a cover that drops the refusal memory must turn TM-NO-TARGET red', 'mutant passed');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUPER-COORDINATOR-COVERS-SUBS', title: '슈퍼 조율자가 서브의 «못 함»(자기 위반 escalated · 틱 정지 · 위임 기한 초과)을 받아 기한 뒤 직접 집행(서브 지렛대 · 재기동 · 직접 지렛대) · 못 하면 «할 수 없는 것» 일급 카드 · 재귀(OP 층 = COS 틱)', run: scene },
];
