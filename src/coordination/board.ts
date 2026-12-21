// CORE4-COUNCIL-WHOLE-BOARD (0.4.18 P0 · 대표 12-17 03:1x) — the whole board (전체 판) in one read: board@1. Pure: no I/O, no table.
// S: 12-17 02:xx GATE-DESK asked +4 pregate (59 queued) · GUARDIAN's lease door refused «빈 후보 호스트 없음» (it read the on-demand
//    catalog only) · the spot graph launched on the same ask in the same window · stage-slots test cap was already 6→20 · the desk ran
//    4 because each gate host's slot cap (a config table naming hosts long gone) bound it to 2 · host@1 and the world registry had split
//    on the spot rows · one host left «down» for a blocked ssh while it still reported load. Every organ concluded from its own piece.
// C: nobody read demand · supply · cap · run · block for a stage together with the host ledgers, the lease/spot decisions and the Rx
//    owners — so «refuse» and «launch» were both «right» and the true bound (the per-host slot cap) was nobody's conclusion.
// Q: one read that every core organ (OP · COS · GUARDIAN · TC) takes before judging — and that names its own contradictions?
// A: foldBoard(inputs) → board@1 = stages (demand · supply · cap · run · block · owner alive) ⊕ hosts (every ledger side by side ·
//    mismatches named) ⊕ capacity (lease answers · spot decision) ⊕ Rx (owner body · deputy · overdue) ⊕ KPI tree ⊕ contradictions ⊕
//    the bottleneck (unmeasured beats a guess: a ledger split over the bound stage = red «측정 불가», not a capacity conclusion).
//    recheckBoard(first, second): a contradiction is only a judgement input when a second whole read confirms it.
//    core4Council(board, policy): the four organs read the SAME snapshot → one first-short stage + each organ's share + sub blocks
//    risen to their core organ · every row carries board.id.
// 세 얼굴: 관측 = board.json (eln fed board --write) ⊕ board-history.jsonl · 판단 근거 = contradictions[] with evidence ⊕ bottleneck ·
//    수복과 인계 = core4 rows (owner · deputy when the owner has no body · board id) — the organs act through their own doors.
import { createHash } from 'node:crypto';
import type { Pressure } from './pressure.js';
import type { Terrain } from './terrain.js';

export interface SourceRead { id: string; ok: boolean; at: string | null; ref: string; error?: string }
export interface StageSlotFact { stage: string; purpose: string | null; cap: number; room: number | null; blocked: string | null; queue: number | null; laneHosts: string[] }
export interface DeskLaneFact { lane: string; queued: number; running: number; room: number; needSlots: number; action: string }
export interface LeaseAnswer { at: string; lane: string; by: string; requestBy: string | null; decision: string; slots: number; why: string }
export interface SpotFact { decision: { at: string; choice: string; why: string; decidedBy: string } | null; workers: { host: string; state: string }[] }
/** One lane host as the desk sees it: measured room (load · cores) vs the per-host slot cap the desk applies · free = min. */
export interface LaneHostRoom { purpose: string; host: string; measured: number; slotCap: number | null; free: number }
export interface HostLedgerFact { id: string; lifecycle: string; health: string; registryHealth: string | null; state: string; serving: boolean; roles: string[] }
export interface RegistryHostFact { id: string; state: string; health: string | null; registered: boolean; loadFresh?: boolean }
export interface RxFact { id: string; stage: string; owner: string; holder: string; due: string; status: string; from: string }
export interface BodyFact { actor: string; kind: string; alive: boolean | null; lastTickAt: string | null; deputy: string | null; up: string | null }
export interface BoardInputs {
  at: string;
  windowMin: number;
  supplier: string;
  sources: SourceRead[];
  terrain: Terrain | null;
  pressure: Pressure | null;
  stageSlots: StageSlotFact[] | null;
  desk: DeskLaneFact[] | null;
  leases: LeaseAnswer[] | null;
  spot: SpotFact | null;
  laneRooms: LaneHostRoom[] | null;
  hostLedger: HostLedgerFact[] | null;
  registry: RegistryHostFact[] | null;
  rx: RxFact[] | null;
  /** null = the bodies source could not be read → every owner is «unknown», never «no body» (#47072 r1 m2) */
  bodies: BodyFact[] | null;
  kpi: { landsPerHour: number | null; greensPerHour: number | null } | null;
}

export type ContradictionKind = 'refused-while-idle' | 'organs-disagree' | 'per-host-slot-cap' | 'ledger-split' | 'rx-owner-no-body'
  | 'rx-overdue' | 'source-unreadable' | 'flow-short' | 'sub-blocked' | 'kpi-red';
export interface Contradiction { key: string; kind: ContradictionKind; stage: string | null; owner: string; why: string; evidence: string[] }
export interface BoardStage {
  id: string; owner: string | null; ownerAlive: boolean | null;
  slotStage: string | null; purpose: string | null;
  demand: number | null; running: number | null; deskRoom: number | null; cap: number | null; laneRoom: number | null;
  blocked: string | null; state: 'short' | 'ok' | 'blind'; why: string;
}
export interface BoardHost {
  id: string; host1: string | null; registry: string | null; spot: string | null; lanes: string[];
  measured: number | null; slotCap: number | null; free: number | null;
}
export interface Bottleneck { stage: string; kind: 'unmeasured' | 'per-host-slot-cap' | 'flow'; owner: string; why: string; evidence: string[] }
export interface KpiNode { id: string; value: number | null; target: number | null; state: 'red' | 'green' | 'unmeasured'; children: KpiNode[] }
export interface Board {
  schema: 'board@1'; id: string; at: string;
  sources: SourceRead[];
  measurable: boolean;
  stages: BoardStage[];
  hosts: { rows: BoardHost[]; mismatches: { host: string; why: string }[] };
  capacity: { refusals: LeaseAnswer[]; spot: SpotFact['decision']; spotLive: number };
  rx: (RxFact & { ownerAlive: boolean | null; deputy: string | null; overdue: boolean })[];
  kpi: KpiNode;
  contradictions: Contradiction[];
  bottleneck: Bottleneck | null;
  line: string;
}

const LIVE_SPOT = new Set(['launching', 'joining', 'onboarding', 'ready', 'draining']);
const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);

/** The board snapshot id: a hash of what was read (not of when) — two reads of the same world give the same id. */
export function boardId(b: Omit<Board, 'id' | 'line'>): string {
  const { at: _at, sources, ...rest } = b;
  const body = JSON.stringify({ ...rest, sources: sources.map(s => ({ id: s.id, ok: s.ok })) });
  return `board-${createHash('sha256').update(body).digest('hex').slice(0, 12)}`;
}

export function foldBoard(inp: BoardInputs): Board {
  const now = ms(inp.at);
  const inWindow = (iso: string) => Number.isFinite(ms(iso)) && now - ms(iso) <= inp.windowMin * 60_000;
  const body = new Map((inp.bodies ?? []).map(b => [b.actor, b]));
  // a seat / person has no loop body to measure (null = unknown, not dead) · an actor absent from the liaison map has no body at all
  // bodies unread = unknown for everyone (a source outage must not appoint deputies)
  const alive = (actor: string | null): boolean | null => (!actor || !inp.bodies ? null : body.has(actor) ? body.get(actor)!.alive : false);
  const contradictions: Contradiction[] = [];
  const add = (c: Omit<Contradiction, 'key'>, subject = '') => {
    const key = `${c.kind}:${c.stage ?? '-'}:${c.owner}${subject ? `:${subject}` : ''}`;
    if (!contradictions.some(x => x.key === key)) contradictions.push({ key, ...c });
  };

  // ── sources: a source that cannot be read is named, never a silent green
  for (const s of inp.sources.filter(x => !x.ok)) add({ kind: 'source-unreadable', stage: null, owner: 'COS', why: `원천 ${s.id} 못 읽음 (${s.error ?? '?'}) — 그 조각은 측정 불가`, evidence: [s.ref] }, s.id);

  // ── hosts: every ledger side by side (host@1 · world registry · spot fleet · lane rooms)
  const ids = new Set<string>();
  const h1 = new Map((inp.hostLedger ?? []).map(h => [h.id, h])); h1.forEach((_, k) => ids.add(k));
  const reg = new Map((inp.registry ?? []).map(h => [h.id, h])); reg.forEach((_, k) => ids.add(k));
  const spot = new Map((inp.spot?.workers ?? []).filter(w => LIVE_SPOT.has(w.state)).map(w => [w.host, w])); spot.forEach((_, k) => ids.add(k));
  const lanesOf = new Map<string, string[]>();
  for (const s of inp.stageSlots ?? []) for (const h of s.laneHosts) { ids.add(h); lanesOf.set(h, [...(lanesOf.get(h) ?? []), s.stage]); }
  const room = new Map<string, LaneHostRoom>();
  for (const r of inp.laneRooms ?? []) { ids.add(r.host); room.set(r.host, r); }
  const mismatches: { host: string; why: string }[] = [];
  const rows: BoardHost[] = [...ids].sort().map(id => {
    const a = h1.get(id); const r = reg.get(id); const sp = spot.get(id); const lr = room.get(id);
    const why: string[] = [];
    const activeIn1 = !!a && a.state === 'active';
    const activeInReg = !!r && r.registered && r.state !== 'removed' && r.state !== 'retired';
    if (inp.hostLedger && inp.registry) {
      if (activeIn1 && !activeInReg) why.push('host@1 에 있음 · world registry 에 없음');
      if (!activeIn1 && activeInReg) why.push('world registry 에 있음 · host@1 에 없음');
    }
    if (sp && sp.state === 'ready' && inp.hostLedger && !activeIn1) why.push(`spot fleet ready · host@1 에 없음`);
    if ((lanesOf.get(id)?.length ?? 0) > 0 && inp.hostLedger && !activeIn1) why.push(`레인(${lanesOf.get(id)!.join('·')})에 열림 · host@1 에 없음`);
    if ((lanesOf.get(id)?.length ?? 0) > 0 && inp.spot && /^spot/u.test(a?.lifecycle ?? '') && !sp) why.push(`레인(${lanesOf.get(id)!.join('·')})에 열림 · spot fleet 에 살아 있는 행 없음`);
    if (a && r && a.registryHealth && r.health && a.registryHealth !== r.health) why.push(`health 갈림 host@1 ${a.registryHealth} · registry ${r.health}`);
    if (r && r.health === 'down' && r.loadFresh) why.push('registry down · 부하 보고는 신선 (도달 경로만 막힘?)');
    for (const w of why) mismatches.push({ host: id, why: w });
    return { id, host1: a ? `${a.state}/${a.registryHealth ?? a.health}` : null, registry: r ? `${r.state}/${r.health ?? '?'}` : null, spot: sp?.state ?? null,
      lanes: lanesOf.get(id) ?? [], measured: lr?.measured ?? null, slotCap: lr?.slotCap ?? null, free: lr?.free ?? null };
  });

  // ── stages: pressure (flow) ⊕ stage-slots (cap · room · block) ⊕ desk (queued · running · room) — joined by data, never by name
  const slotOf = (stage: string) => (inp.stageSlots ?? []).find(s => s.stage === stage || s.purpose === stage) ?? null;
  const deskOf = (purpose: string | null, stage: string) => {
    const lanes = (inp.desk ?? []).filter(d => d.lane === stage || (purpose !== null && d.lane === purpose));
    if (!lanes.length) return null;
    // the desk's per-lane rows repeat per job kind — the lane total is the row with the largest queue (the group row)
    return lanes.reduce((a, b) => (b.queued > a.queued ? b : a));
  };
  const order = inp.terrain?.stages.map(s => s.id) ?? (inp.pressure?.rows.map(r => r.stage) ?? []);
  const stages: BoardStage[] = order.map(id => {
    const t = inp.terrain?.stages.find(s => s.id === id);
    const p = inp.pressure?.rows.find(r => r.stage === id);
    const sl = slotOf(id); const dk = deskOf(sl?.purpose ?? null, id);
    const owner = p?.owner ?? t?.owner ?? null;
    const demand = dk?.queued ?? sl?.queue ?? (p?.state === 'short' ? p.needUnits ?? null : null);
    return { id, owner, ownerAlive: alive(owner), slotStage: sl?.stage ?? null, purpose: sl?.purpose ?? null,
      demand, running: dk?.running ?? null, deskRoom: dk?.room ?? null, cap: sl?.cap ?? null, laneRoom: sl?.room ?? null,
      blocked: sl?.blocked ?? null, state: p?.state ?? 'blind', why: p?.why ?? 'no pressure row (unmeasured)' };
  });

  // ── capacity: lease answers ⊕ spot decision in the window
  const refusals = (inp.leases ?? []).filter(l => l.decision === 'refused' && inWindow(l.at));
  const spotDec = inp.spot?.decision && inWindow(inp.spot.decision.at) ? inp.spot.decision : null;
  const spotLive = spot.size;

  for (const st of stages) {
    const lane = st.purpose ?? st.id;
    const laneRefused = refusals.filter(r => r.lane === lane);
    const laneHosts = (inp.laneRooms ?? []).filter(r => r.purpose === lane);
    const idle = laneHosts.filter(r => r.measured > 0).length + [...spot.values()].filter(w => w.state === 'onboarding' || w.state === 'ready').length;
    // K1 · the lease door said «no host» while demand waits and hosts with measured room (or live spot workers) exist
    if (laneRefused.length && (st.demand ?? 0) > 0 && idle > 0)
      add({ kind: 'refused-while-idle', stage: st.id, owner: inp.supplier, why: `${lane} 수요 ${st.demand} · 측정 여유 호스트·살아 있는 스팟 ${idle} · 그런데 임대 문 거절 ${laneRefused.length}회 («${laneRefused.at(-1)!.why.slice(0, 60)}»)`,
        evidence: laneRefused.map(r => `lease:${r.at}`) });
    // K2 · two organs answered the same ask opposite ways
    if (laneRefused.length && spotDec?.choice === 'launch')
      add({ kind: 'organs-disagree', stage: st.id, owner: inp.supplier, why: `임대 문 거절 · 스팟 그래프 launch (${spotDec.decidedBy} ${spotDec.at}) — 같은 요청에 반대 답`, evidence: [`spot:${spotDec.at}`, `lease:${laneRefused.at(-1)!.at}`] });
    // K3 · the cap is not the bound: the desk runs below the stage's cap/lane room while demand waits — the hosts' slot cap binds
    const capRoom = Math.min(st.cap ?? Infinity, st.laneRoom ?? Infinity);
    const deskTotal = st.deskRoom !== null || st.running !== null ? (st.running ?? 0) + (st.deskRoom ?? 0) : null;
    const capped = laneHosts.filter(r => r.slotCap !== null && r.slotCap < r.measured);
    if ((st.demand ?? 0) > (st.running ?? 0) && Number.isFinite(capRoom) && deskTotal !== null && deskTotal < capRoom && capped.length)
      add({ kind: 'per-host-slot-cap', stage: st.id, owner: inp.supplier,
        why: `진짜 병목 = 호스트별 슬롯 상한 · ${st.slotStage ?? st.id} 상한 ${st.cap} · 레인 여유 ${st.laneRoom} · 데스크 실행 ${st.running}+여유 ${st.deskRoom} · 대기 ${st.demand} · 상한에 묶인 호스트 ${capped.length} (측정 여유 ${capped.reduce((a, r) => a + r.measured, 0)} → 슬롯 ${capped.reduce((a, r) => a + (r.slotCap ?? 0), 0)})`,
        evidence: capped.map(r => `slot-cap:${r.host}=${r.slotCap}<${r.measured}`) });
    // ledger split over a host this stage opens → the stage cannot be measured
    const split = mismatches.filter(m => rows.find(h => h.id === m.host)?.lanes.includes(st.slotStage ?? '') || laneHosts.some(r => r.host === m.host));
    if (split.length)
      add({ kind: 'ledger-split', stage: st.id, owner: inp.supplier, why: `원장 불일치 ${split.length} (${split.slice(0, 3).map(m => `${m.host}: ${m.why}`).join(' · ')}) — 이 단계 측정 불가`, evidence: split.map(m => `host:${m.host}`) });
    if (st.state === 'short' && st.owner) add({ kind: 'flow-short', stage: st.id, owner: st.owner, why: st.why, evidence: [`pressure:${st.id}`] });
  }

  // ── Rx: owner body · deputy · overdue
  const rx = (inp.rx ?? []).filter(r => r.status === 'open').map(r => {
    const holder = r.holder || r.owner;
    const ownerAlive = alive(holder);
    const b = body.get(holder);
    const deputy = ownerAlive === false ? b?.deputy ?? b?.up ?? null : null;
    const overdue = Number.isFinite(ms(r.due)) && ms(r.due) < now;
    if (ownerAlive === false) add({ kind: 'rx-owner-no-body', stage: r.stage, owner: deputy ?? 'OP', why: `처방 ${r.id} 주인 ${holder} 몸 없음${b ? '' : '(liaison-map 에 없음)'} → 대리 ${deputy ?? 'OP'}`, evidence: [`rx:${r.id}`] }, r.id);
    if (overdue) add({ kind: 'rx-overdue', stage: r.stage, owner: 'COS', why: `처방 ${r.id} 기한 ${r.due} 지남 · 주인 ${holder}`, evidence: [`rx:${r.id}`] }, r.id);
    return { ...r, ownerAlive, deputy, overdue };
  });

  // ── KPI tree: lands/h against the target in force → each stage's need
  const target = inp.pressure?.target.landsPerHour ?? null;
  const lands = inp.kpi?.landsPerHour ?? null;
  const kpi: KpiNode = { id: 'landing.lands_per_hour', value: lands, target, state: lands === null || target === null ? 'unmeasured' : lands >= target ? 'green' : 'red',
    children: (inp.pressure?.rows ?? []).map(r => ({ id: `stage.${r.stage}`, value: r.ratePerH, target: r.needPerH, state: r.state === 'short' ? 'red' : r.state === 'blind' ? 'unmeasured' : 'green', children: [] })) };
  if (kpi.state === 'red') add({ kind: 'kpi-red', stage: null, owner: 'OP', why: `착지 ${lands}/h < 목표 ${target}/h`, evidence: ['kpi:lands_per_hour'] });

  // ── bottleneck: unmeasured beats a guess · then the per-host bound · then the first short flow
  const firstShort = stages.find(s => s.state === 'short') ?? null;
  const front = firstShort ?? stages.find(s => contradictions.some(c => c.stage === s.id && c.kind === 'per-host-slot-cap')) ?? null;
  let bottleneck: Bottleneck | null = null;
  if (front) {
    const bound = contradictions.find(c => c.stage === front.id && c.kind === 'per-host-slot-cap')
      ?? stages.map(s => contradictions.find(c => c.stage === s.id && c.kind === 'per-host-slot-cap')).find(Boolean) ?? null;
    const target = bound ? stages.find(s => s.id === bound.stage)! : front;
    const split = contradictions.find(c => c.stage === target.id && c.kind === 'ledger-split');
    if (split) bottleneck = { stage: target.id, kind: 'unmeasured', owner: split.owner, why: `측정 불가 빨강 — ${split.why}`, evidence: split.evidence };
    else if (bound) bottleneck = { stage: bound.stage!, kind: 'per-host-slot-cap', owner: bound.owner, why: bound.why, evidence: bound.evidence };
    else bottleneck = { stage: front.id, kind: 'flow', owner: front.owner ?? 'OP', why: front.why, evidence: [`pressure:${front.id}`] };
  }
  const measurable = !contradictions.some(c => c.kind === 'ledger-split' && c.stage === bottleneck?.stage) && inp.sources.every(s => s.ok);

  const draft = { schema: 'board@1' as const, at: inp.at, sources: inp.sources, measurable, stages, hosts: { rows, mismatches },
    capacity: { refusals, spot: spotDec, spotLive }, rx, kpi, contradictions, bottleneck };
  const id = boardId(draft);
  return { ...draft, id, line: boardLine({ ...draft, id }) };
}

export function boardLine(b: Pick<Board, 'id' | 'measurable' | 'contradictions' | 'bottleneck' | 'hosts' | 'stages'>): string {
  const bn = b.bottleneck ? `${b.bottleneck.kind === 'unmeasured' ? '🔴측정 불가' : '병목'} ${b.bottleneck.stage}(${b.bottleneck.kind})→${b.bottleneck.owner}` : '병목 없음';
  return `${b.id} · 단계 ${b.stages.length} · 모순 ${b.contradictions.length} · 원장 불일치 ${b.hosts.mismatches.length} · ${bn}${b.measurable ? '' : ' · 측정 불가 있음'}`;
}

/** Contradiction kinds that change a judgement — a second whole read must confirm them before anyone acts on them. */
export const JUDGEMENT_KINDS: ReadonlySet<ContradictionKind> = new Set(['refused-while-idle', 'organs-disagree', 'per-host-slot-cap', 'ledger-split', 'rx-owner-no-body']);

/** «판 전체 재확인»: contradictions present in both reads are confirmed · in the first only = transient (not a judgement input). */
export function recheckBoard(first: Board, second: Board): { board: Board; confirmed: string[]; transient: string[]; rechecked: boolean } {
  const need = first.contradictions.filter(c => JUDGEMENT_KINDS.has(c.kind));
  if (!need.length) return { board: second, confirmed: [], transient: [], rechecked: false };
  const keys = new Set(second.contradictions.map(c => c.key));
  return { board: second, confirmed: need.filter(c => keys.has(c.key)).map(c => c.key), transient: need.filter(c => !keys.has(c.key)).map(c => c.key), rechecked: true };
}

// ── core4 council ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Core4Member { share: string; subs: string[]; kinds: ContradictionKind[] }
export interface Core4Policy { members: Record<string, Core4Member>; refusalsMin: number; windowMin: number; bodyMaxAgeMin: number; cardMaxAgeMin: number }
export function parseCore4Policy(doc: unknown): Core4Policy {
  const d = (doc ?? {}) as { schema?: string; members?: Record<string, { share?: string; subs?: string[]; kinds?: string[] }>; escalate?: { refusals_min?: number }; window_min?: number; body_max_age_min?: number; card_max_age_min?: number };
  if (d.schema !== 'core4-council@1') throw new Error('core4-council policy: schema core4-council@1 required');
  const num = (v: unknown, name: string) => { if (typeof v !== 'number' || !(v > 0)) throw new Error(`core4-council policy: ${name} must be a positive number`); return v; };
  const members: Record<string, Core4Member> = {};
  for (const [k, m] of Object.entries(d.members ?? {})) {
    if (!m.share || !Array.isArray(m.kinds)) throw new Error(`core4-council policy: member ${k} needs share and kinds`);
    members[k] = { share: m.share, subs: m.subs ?? [], kinds: m.kinds as ContradictionKind[] };
  }
  if (Object.keys(members).length !== 4) throw new Error('core4-council policy: exactly four members');
  return { members, refusalsMin: num(d.escalate?.refusals_min, 'escalate.refusals_min'), windowMin: num(d.window_min, 'window_min'),
    bodyMaxAgeMin: num(d.body_max_age_min, 'body_max_age_min'), cardMaxAgeMin: num(d.card_max_age_min, 'card_max_age_min') };
}

export interface Core4Row { board: string; at: string; organ: string; share: string; kind: ContradictionKind | 'first-short'; stage: string | null; to: string; why: string; evidence: string[]; confirmed: boolean }
export interface Core4Tick { board: string; at: string; first: Bottleneck | null; rows: Core4Row[]; escalations: Core4Row[]; conflicts: string[]; recheckRequired: boolean; line: string }

/** The four organs read the same board: one first-short stage (the bottleneck) · each organ's share · sub blocks risen to their core
 *  organ (refused ≥ refusalsMin · Rx overdue · owner without a body) · confirmed = in `confirmed` (recheck) or not a judgement kind. */
export function core4Council(board: Board, policy: Core4Policy, confirmed: readonly string[] | null): Core4Tick {
  const ok = (c: Contradiction) => !JUDGEMENT_KINDS.has(c.kind) || (confirmed?.includes(c.key) ?? false);
  const rows: Core4Row[] = [];
  const memberOfSub = (sub: string) => Object.entries(policy.members).find(([, m]) => m.subs.includes(sub))?.[0] ?? null;
  for (const [organ, m] of Object.entries(policy.members)) {
    for (const c of board.contradictions.filter(x => m.kinds.includes(x.kind))) {
      // a flow-short stage belongs to TC only when its owner is one of TC's subs · otherwise to the organ owning that sub (or OP)
      if (c.kind === 'flow-short' && !m.subs.includes(c.owner)) continue;
      rows.push({ board: board.id, at: board.at, organ, share: m.share, kind: c.kind, stage: c.stage, to: c.kind === 'flow-short' ? c.owner : c.owner, why: c.why, evidence: c.evidence, confirmed: ok(c) });
    }
  }
  // sub blocks rise: a sub-coordinator refused refusalsMin times in the window → its core organ
  const escalations: Core4Row[] = [];
  const byReq = new Map<string, LeaseAnswer[]>();
  for (const r of board.capacity.refusals) if (r.requestBy) byReq.set(r.requestBy, [...(byReq.get(r.requestBy) ?? []), r]);
  for (const [sub, rs] of byReq) {
    const core = memberOfSub(sub);
    if (core && rs.length >= policy.refusalsMin)
      escalations.push({ board: board.id, at: board.at, organ: core, share: policy.members[core]!.share, kind: 'sub-blocked', stage: rs[0]!.lane, to: core,
        why: `${sub} 요청 거절 ${rs.length}회 (${rs[0]!.lane}) — 하위 막힘 상향`, evidence: rs.map(r => `lease:${r.at}`), confirmed: true });
  }
  for (const r of board.rx.filter(x => x.overdue || x.ownerAlive === false)) {
    const core = memberOfSub(r.holder || r.owner) ?? 'COS';
    escalations.push({ board: board.id, at: board.at, organ: core, share: policy.members[core]?.share ?? 'tracking', kind: 'sub-blocked', stage: r.stage, to: r.deputy ?? core,
      why: `${r.holder || r.owner} 처방 ${r.id} ${r.ownerAlive === false ? '주인 몸 없음' : '기한 지남'} — 하위 막힘 상향${r.deputy ? ` · 대리 ${r.deputy}` : ''}`, evidence: [`rx:${r.id}`], confirmed: true });
  }
  // conflicts between shares: the same stage told «short flow — open the owner's door» while the supply side says the door is moot
  const conflicts: string[] = [];
  const first = board.bottleneck;
  for (const st of new Set(rows.map(r => r.stage).filter((s): s is string => !!s))) {
    const kinds = new Set(rows.filter(r => r.stage === st).map(r => r.kind));
    if (kinds.has('flow-short') && (kinds.has('per-host-slot-cap') || kinds.has('refused-while-idle'))) conflicts.push(`${st}: 흐름 부족(TC) ⊕ 공급 모순(수호자) — 판 재확인 뒤 공급 쪽 병목이 먼저`);
  }
  const recheckRequired = board.contradictions.some(c => JUDGEMENT_KINDS.has(c.kind)) && confirmed === null;
  const line = `${board.id} · 첫 부족 ${first ? `${first.stage}(${first.kind})→${first.owner}` : '없음'} · 몫 ${rows.length} · 상향 ${escalations.length}${conflicts.length ? ` · 모순 ${conflicts.length}` : ''}${recheckRequired ? ' · 재확인 필요' : ''}`;
  return { board: board.id, at: board.at, first, rows, escalations, conflicts, recheckRequired, line };
}

/** One organ's judgement card: its share of the board · the board id the judgement cites · stale after cardMaxAgeMin. */
export interface BoardCard { schema: 'board-card@1'; board: string; at: string; organ: string; measurable: boolean; bottleneck: Bottleneck | null; rows: Core4Row[]; escalations: Core4Row[]; holds: { stage: string; slotStage: string | null; why: string }[]; line: string }
export function boardCard(board: Board, tick: Core4Tick, organ: string): BoardCard {
  const rows = tick.rows.filter(r => r.organ === organ);
  const escalations = tick.escalations.filter(r => r.organ === organ || r.to === organ);
  // a stage whose cap is not its bound (or whose ledgers split) is held from a cap cut — cutting it moves nothing / measures nothing
  const holds = board.contradictions.filter(c => (c.kind === 'per-host-slot-cap' || c.kind === 'ledger-split') && c.stage && (tick.rows.find(r => r.stage === c.stage && r.kind === c.kind)?.confirmed ?? false))
    .map(c => ({ stage: c.stage!, slotStage: board.stages.find(s => s.id === c.stage)?.slotStage ?? null, why: `${c.kind} (${board.id})` }));
  return { schema: 'board-card@1', board: board.id, at: board.at, organ, measurable: board.measurable, bottleneck: board.bottleneck, rows, escalations, holds,
    line: `${organ} · ${board.id} · 몫 ${rows.length} · 상향 ${escalations.length}${holds.length ? ` · 보류 ${holds.map(h => h.slotStage ?? h.stage).join(',')}` : ''}` };
}

/** The guardian's input-cut reads this: a fresh card that holds the stage (cap not the bound / unmeasured) = do not cut. */
export function cardHoldsStage(card: BoardCard | null, slotStage: string, nowMs: number, maxAgeMin: number): string | null {
  if (!card || card.schema !== 'board-card@1' || !(nowMs - Date.parse(card.at) <= maxAgeMin * 60_000)) return null;
  return card.holds.find(h => h.slotStage === slotStage || h.stage === slotStage)?.why ?? null;
}
