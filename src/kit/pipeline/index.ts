// kit/pipeline — PIPELINE-RNR-ONE-STREAM (0.4.4 P0 · 대표 12-02 16:5x «리뷰 루프·판정 루프·수호자·게이트 데스크 사이 소통 개선 및 책임을
// 확실하게 · COS 도 잘 통합 · bloom 4,5» · «스케일링·계약·KPI 확인»). 우산 = 내부 문서 `PIPELINE-RNR` · 계약 = graphs/contracts/pipeline.yaml.
//
// S: the stage A · hand-off · KPI · capacity knob of pregate → review → land → judge lived in five places that disagreed (liaison-map
//    rnr · decision-routing · KPI tree · stage-slots · agent.yaml) · 12-02 the review/judge capsules failed 200/200 for ten hours and
//    every reader saw «waiting» (the guardian: «ceiling 8 reached»).
// C: no contract · one signal had several writers · nobody told saturation from failure · the ceiling had no owner.
// A: this pure kit over the ONE contract: parse ⊕ lint (against the facts the caller reads) ⊕ foldPipelineBoard (demand = the A's
//    op-phase capacity rows · supply = the guardian's stage-slots cap · desired = the knob in force → state ok | waiting | saturated |
//    failing | silent) ⊕ decideStageCapacity (COS: sustained saturation → one knob step inside the signed cap · else OP).
//    No new ledger · no new writer: the board is a fold anyone recomputes from the same sources.
//
// 세 얼굴: 관측 = the board (eln phase capacity · situation lines) / 판단 근거 = the contract numbers (balance) ⊕ the signed resource plan /
//   수복과 인계 = saturated → COS knob step (auto inside the signed cap · OP first-class outside) · failing / waiting → the stage A ·
//   capsule streak → RUN-DOCTOR · silent → RUN-DOCTOR.
import { parse } from 'yaml';

export const PIPELINE_SCHEMA = 'pipeline-contract@1';
export type StageState = 'ok' | 'waiting' | 'saturated' | 'failing' | 'silent';

export interface Balance {
  readonly waitPerSlotMax: number; readonly saturationMin: number; readonly sustainMin: number; readonly failingRate: number; readonly failingMinRuns: number;
  readonly silentAfterMin: number; readonly relaxWaitPerSlot: number; readonly relaxAfterMin: number; readonly supplyLagMaxMin: number;
}
export interface StageKnob { readonly actor: string; readonly name: string; readonly step: number; readonly max: number | null }
export interface StageContract {
  readonly id: string; readonly liaisonStage: string; readonly A: string;
  readonly input: { readonly ledger: string; readonly rows: readonly string[]; readonly from: readonly string[] };
  readonly output: { readonly ledger: string; readonly rows: readonly string[]; readonly to: readonly string[] };
  readonly kpi: { readonly name: string; readonly measure: string };
  readonly demand: string;
  readonly supply: { readonly slotsStage: string | null; readonly fromDemand: 'ceiling' | null };
  readonly knob: StageKnob | null;
  readonly decisionKind: string;
  readonly exceptions: Readonly<Record<string, string>>;
}
export interface PipelineContract {
  readonly order: readonly string[];
  readonly balance: Balance;
  readonly capsule: { readonly successWindow: number; readonly failStreakIncident: number; readonly incidentOwner: string; readonly successMaxAgeMin?: number };
  readonly stages: ReadonlyMap<string, StageContract>;
  readonly capacityOwner: { readonly A: string; readonly liaisonStage: string; readonly kpi: string; readonly decisionKind: string };
  /** TC-ORG-REPARENT (대표 12-17): the stage A's liaison-map `up` (the command line) · absent = the capacity owner (the 12-03 rule). */
  readonly stageParent?: string;
  readonly supplyOwner: { readonly A: string; readonly kpi: string };
  readonly landable: readonly { readonly id: string; readonly refuse: readonly string[]; readonly owner: string }[];
  readonly landTime: readonly string[];
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : []);
const ADDR = /^[A-Z][A-Z0-9_-]{0,63}$/u;

/** Parse the contract. Structural errors are returned (the lint is fail-closed) — readers use the live loader (null on error). */
export function parsePipelineContract(text: string): { contract: PipelineContract | null; errors: string[] } {
  const errors: string[] = [];
  let raw: Record<string, unknown>;
  try { raw = obj(parse(text)); } catch (e) { return { contract: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (raw.schema !== PIPELINE_SCHEMA) errors.push(`schema: expected ${PIPELINE_SCHEMA}, got ${String(raw.schema)}`);
  const num = (o: Record<string, unknown>, k: string, at: string, min = 0): number => {
    const v = o[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) { errors.push(`${at}.${k}: a number ≥ ${min}`); return NaN; }
    return v;
  };
  const b = obj(raw.balance);
  const balance: Balance = {
    waitPerSlotMax: num(b, 'wait_per_slot_max', 'balance'), saturationMin: num(b, 'saturation_min', 'balance'), sustainMin: num(b, 'sustain_min', 'balance', 1),
    failingRate: num(b, 'failing_rate', 'balance'), failingMinRuns: num(b, 'failing_min_runs', 'balance', 1), silentAfterMin: num(b, 'silent_after_min', 'balance', 1),
    relaxWaitPerSlot: num(b, 'relax_wait_per_slot', 'balance'), relaxAfterMin: num(b, 'relax_after_min', 'balance', 1), supplyLagMaxMin: num(b, 'supply_lag_max_min', 'balance', 1),
  };
  const cp = obj(raw.capsule);
  const capsule = { successWindow: num(cp, 'success_window', 'capsule', 1), failStreakIncident: num(cp, 'fail_streak_incident', 'capsule', 1), incidentOwner: up(cp.incident_owner),
    ...(cp.success_max_age_min === undefined ? {} : { successMaxAgeMin: num(cp, 'success_max_age_min', 'capsule', 1) }) };
  if (!ADDR.test(capsule.incidentOwner)) errors.push('capsule.incident_owner: an address');
  const order = strs(raw.order);
  const stages = new Map<string, StageContract>();
  for (const [id, r0] of Object.entries(obj(raw.stages))) {
    const r = obj(r0); const at = `stages.${id}`;
    const A = up(r.A); if (!ADDR.test(A)) errors.push(`${at}.A: one address`);
    const k = obj(r.kpi); const inp = obj(r.input); const out = obj(r.output); const sup = obj(r.supply);
    if (typeof k.name !== 'string' || !k.name) errors.push(`${at}.kpi.name: the A's KPI`);
    if (typeof k.measure !== 'string' || !k.measure) errors.push(`${at}.kpi.measure: a situation key — never null for a pipeline stage`);
    let knob: StageKnob | null = null;
    if (r.knob !== null && r.knob !== undefined) {
      const kn = obj(r.knob);
      const step = typeof kn.step === 'number' && kn.step > 0 ? kn.step : NaN;
      if (!ADDR.test(up(kn.actor)) || typeof kn.name !== 'string' || !Number.isFinite(step)) errors.push(`${at}.knob: { actor, name, step > 0, max? } or null`);
      knob = { actor: up(kn.actor), name: String(kn.name ?? ''), step, max: typeof kn.max === 'number' && kn.max > 0 ? kn.max : null };
    }
    const slotsStage = typeof sup.slots_stage === 'string' ? sup.slots_stage : null;
    const fromDemand = sup.from_demand === 'ceiling' ? 'ceiling' as const : null;
    if (!slotsStage && !fromDemand) errors.push(`${at}.supply: { slots_stage } or { from_demand: ceiling }`);
    const exceptions: Record<string, string> = {};
    for (const [ek, ev] of Object.entries(obj(r.exceptions))) if (typeof ev === 'string') exceptions[ek] = ek === 'agent_down' ? ev.trim() : up(ev);
    if (exceptions.first !== A) errors.push(`${at}.exceptions.first: the stage A (${A}) answers first`);
    if (typeof r.decision_kind !== 'string' || !r.decision_kind) errors.push(`${at}.decision_kind: a decision-routing.yaml kind`);
    stages.set(id, {
      id, liaisonStage: String(r.liaison_stage ?? ''), A,
      input: { ledger: String(inp.ledger ?? ''), rows: strs(inp.rows), from: strs(inp.from).map(up) },
      output: { ledger: String(out.ledger ?? ''), rows: strs(out.rows), to: strs(out.to).map(up) },
      kpi: { name: String(k.name ?? ''), measure: String(k.measure ?? '') },
      demand: up(r.demand) || A, supply: { slotsStage, fromDemand }, knob, decisionKind: String(r.decision_kind ?? ''), exceptions,
    });
    if (!r.liaison_stage) errors.push(`${at}.liaison_stage: the liaison-map rnr domain`);
  }
  for (const s of order) if (!stages.has(s)) errors.push(`order: ${s} has no stages.${s}`);
  for (const s of stages.keys()) if (!order.includes(s)) errors.push(`stages.${s}: not in order`);
  const co = obj(raw.capacity_owner); const so = obj(raw.supply_owner);
  const capacityOwner = { A: up(co.A), liaisonStage: String(co.liaison_stage ?? ''), kpi: String(co.kpi ?? ''), decisionKind: String(co.decision_kind ?? '') };
  const supplyOwner = { A: up(so.A), kpi: String(so.kpi ?? '') };
  if (!ADDR.test(capacityOwner.A) || !capacityOwner.kpi || !capacityOwner.liaisonStage || !capacityOwner.decisionKind) errors.push('capacity_owner: { A, liaison_stage, kpi, decision_kind }');
  if (!ADDR.test(supplyOwner.A) || !supplyOwner.kpi) errors.push('supply_owner: { A, kpi }');
  const landable = (Array.isArray(raw.landable) ? raw.landable : []).map((x, i) => {
    const r = obj(x);
    if (typeof r.id !== 'string' || !Array.isArray(r.refuse)) errors.push(`landable[${i}]: { id, refuse: [...], owner }`);
    return { id: String(r.id ?? ''), refuse: strs(r.refuse), owner: up(r.owner) };
  });
  if (!landable.length) errors.push('landable: the «착지 가능» clauses');
  const landTime = strs(raw.land_time);
  const seen = new Map<string, string>();
  for (const c of landable) for (const cls of c.refuse) { if (seen.has(cls)) errors.push(`landable: ${cls} in ${seen.get(cls)} and ${c.id}`); seen.set(cls, c.id); }
  for (const cls of landTime) if (seen.has(cls)) errors.push(`land_time: ${cls} is also landable clause ${seen.get(cls)}`);
  const stageParent = up(raw.stage_parent);
  if (raw.stage_parent !== undefined && !ADDR.test(stageParent)) errors.push('stage_parent: an address (the stage A\'s liaison-map up)');
  const ok = errors.length === 0;
  return { contract: ok ? { order, balance, capsule, stages, capacityOwner, ...(stageParent ? { stageParent } : {}), supplyOwner, landable, landTime } : null, errors };
}

// ── lint: the contract against the facts the caller reads (liaison map · decision routing · agents · stage-slots · op-phase) ──

export interface PipelineLintFacts {
  readonly actorOf?: (address: string) => string;
  /** liaison-map rnr: the A of a domain (null = no such domain). */
  readonly rnrA: (domain: string) => string | null;
  /** liaison-map actors: sla_min · up (null = no such actor). */
  readonly actor: (address: string) => { readonly slaMin: number; readonly up: string | null } | null;
  /** liaison-map kpi_tree: the row of a stage (undefined = no row). */
  readonly kpiRow: (stage: string) => { readonly kpi: string; readonly owner: string; readonly measure: string | null } | undefined;
  /** agent.yaml facts by address: KPI names · policy keys · contract refs (null = no loop agent). */
  readonly agent: (address: string) => { readonly kpis: readonly string[]; readonly policies: readonly string[]; readonly contractStages: readonly string[] } | null;
  /** decision-routing.yaml: the owner of a kind (null = no such kind). */
  readonly decisionOwner: (kind: string) => string | null;
  /** graphs/policies/stage-slots.yaml: the stage's wait_per_slot_up (null = no such stage) · and its ceiling_knob. */
  readonly slotsStage: (stage: string) => { readonly waitPerSlotUp: number; readonly ceilingKnob: { actor: string; name: string } | null } | null;
  /** graphs/policies/op-phase.yaml observed.stale_after_min (null = unread). */
  readonly opPhaseStaleAfterMin: number | null;
}
export interface PipelineFinding { readonly level: 'error' | 'warning'; readonly code: string; readonly message: string }

export function lintPipelineContract(c: PipelineContract, f: PipelineLintFacts): PipelineFinding[] {
  const out: PipelineFinding[] = [];
  const err = (code: string, message: string) => out.push({ level: 'error', code, message });
  const warn = (code: string, message: string) => out.push({ level: 'warning', code, message });
  for (const s of c.stages.values()) {
    const at = `pipeline ${s.id}`;
    const rA = f.rnrA(s.liaisonStage);
    if (rA === null) err('pipeline-rnr', `${at}: liaison_stage ${s.liaisonStage} is not a liaison-map rnr domain`);
    else if (rA !== s.A) err('pipeline-rnr-a', `${at}: A ${s.A} but liaison-map rnr ${s.liaisonStage} A = ${rA} — one A`);
    const actor = f.actor(s.A);
    if (!actor) err('pipeline-actor', `${at}: A ${s.A} is not a liaison-map actor`);
    const row = f.kpiRow(s.liaisonStage);
    if (!row) err('pipeline-kpi-row', `${at}: no kpi_tree row for stage ${s.liaisonStage}`);
    else {
      if (row.kpi !== s.kpi.name) err('pipeline-kpi', `${at}: kpi ${s.kpi.name} but kpi_tree ${s.liaisonStage} kpi = ${row.kpi}`);
      if (row.measure === null) err('pipeline-kpi-measure-null', `${at}: kpi_tree ${s.liaisonStage} measure null — a pipeline stage KPI must be measured`);
      else if (row.measure !== s.kpi.measure) err('pipeline-kpi-measure', `${at}: measure ${s.kpi.measure} but kpi_tree ${s.liaisonStage} measure = ${row.measure}`);
    }
    const a = f.agent(s.demand);
    if (a) {
      if (!a.kpis.includes(s.kpi.name)) err('pipeline-kpi-owner', `${at}: ${s.demand} agent.yaml has no KPI ${s.kpi.name}`);
      if (!a.contractStages.includes(s.id)) err('pipeline-contract-ref', `${at}: ${s.demand} agent.yaml has no contract: { file: graphs/contracts/pipeline.yaml, stage: ${s.id} }`);
    }
    if ((f.actorOf?.(s.demand) ?? s.demand) !== s.A) err('pipeline-signal-writer', `${at}: demand ${s.demand} ≠ A ${s.A} — the stage's demand has one writer, its A`);
    const owner = f.decisionOwner(s.decisionKind);
    if (owner === null) err('pipeline-decision-kind', `${at}: decision_kind ${s.decisionKind} is not a decision-routing.yaml kind`);
    else if (owner !== s.A) err('pipeline-decision-owner', `${at}: decision ${s.decisionKind} owner ${owner} ≠ A ${s.A}`);
    if (s.knob) {
      const ka = f.agent(s.knob.actor);
      if (!ka) err('pipeline-knob', `${at}: knob actor ${s.knob.actor} is not a loop agent`);
      else if (!ka.policies.includes(s.knob.name)) err('pipeline-knob', `${at}: knob ${s.knob.actor}.${s.knob.name} is not a policies key of its agent.yaml`);
    }
    if (s.supply.slotsStage) {
      const st = f.slotsStage(s.supply.slotsStage);
      if (!st) err('pipeline-supply', `${at}: supply slots_stage ${s.supply.slotsStage} is not a stage-slots.yaml stage`);
      else {
        if (st.waitPerSlotUp !== c.balance.waitPerSlotMax) warn('pipeline-balance', `${at}: stage-slots ${s.supply.slotsStage} wait_per_slot_up ${st.waitPerSlotUp} ≠ balance.wait_per_slot_max ${c.balance.waitPerSlotMax}`);
        if (s.knob && st.ceilingKnob && (st.ceilingKnob.actor !== s.knob.actor || st.ceilingKnob.name !== s.knob.name)) err('pipeline-ceiling-knob', `${at}: stage-slots ${s.supply.slotsStage} ceiling_knob ${st.ceilingKnob.actor}.${st.ceilingKnob.name} ≠ contract knob ${s.knob.actor}.${s.knob.name}`);
      }
    }
    for (const [k, v] of Object.entries(s.exceptions)) if (k !== 'agent_down' && !f.actor(v) && v !== 'OP') err('pipeline-exception', `${at}: exceptions.${k} ${v} is not an actor`);
    if (s.exceptions.agent_down && f.decisionOwner(s.exceptions.agent_down) === null) err('pipeline-exception', `${at}: exceptions.agent_down ${s.exceptions.agent_down} is not a decision-routing.yaml kind`);
    const parent = c.stageParent ?? c.capacityOwner.A;
    if (actor && actor.up !== parent && s.A !== parent) warn('pipeline-up', `${at}: ${s.A} up ${actor.up ?? '—'} — the stage A's second step is ${parent} (${c.stageParent ? 'stage_parent' : 'the capacity owner'} · OP only first-class)`);
  }
  for (const [who, kpi, stage] of [[c.capacityOwner.A, c.capacityOwner.kpi, c.capacityOwner.liaisonStage]] as const) {
    if (f.rnrA(stage) !== who) err('pipeline-rnr-a', `capacity_owner: liaison-map rnr ${stage} A ≠ ${who}`);
    const row = f.kpiRow(stage);
    if (!row) err('pipeline-kpi-row', `capacity_owner: no kpi_tree row for ${stage}`);
    else if (row.measure === null) err('pipeline-kpi-measure-null', `capacity_owner: kpi_tree ${stage} measure null`);
    if (!f.agent(who)?.kpis.includes(kpi)) err('pipeline-kpi-owner', `capacity_owner: ${who} agent.yaml has no KPI ${kpi}`);
  }
  if (f.decisionOwner(c.capacityOwner.decisionKind) !== c.capacityOwner.A) err('pipeline-decision-owner', `capacity_owner: decision ${c.capacityOwner.decisionKind} owner ≠ ${c.capacityOwner.A}`);
  if (!f.agent(c.supplyOwner.A)?.kpis.includes(c.supplyOwner.kpi)) err('pipeline-kpi-owner', `supply_owner: ${c.supplyOwner.A} agent.yaml has no KPI ${c.supplyOwner.kpi}`);
  if (f.opPhaseStaleAfterMin !== null && f.opPhaseStaleAfterMin !== c.balance.silentAfterMin) warn('pipeline-balance', `balance.silent_after_min ${c.balance.silentAfterMin} ≠ op-phase observed.stale_after_min ${f.opPhaseStaleAfterMin}`);
  return out;
}

/** Every land-graph refusal class must sit on one «착지 가능» clause or the land-time list (the contract covers the decide()). */
export function landableCoverage(c: PipelineContract, refusalClasses: readonly string[]): { missing: string[]; unknown: string[] } {
  const covered = new Set([...c.landable.flatMap(l => l.refuse), ...c.landTime]);
  const known = new Set(refusalClasses);
  return { missing: refusalClasses.filter(r => !covered.has(r)), unknown: [...covered].filter(r => !known.has(r)) };
}

// ── the board (pipeline-board@1) — a pure fold, no new ledger ─────────────────────────────────────────────────────────────

/** The A's op-phase capacity row fields the board reads (the shared tick hook writes them · kit/op-phase CAPACITY_FIELDS). */
export interface DemandRow { readonly at: string; readonly actor: string; readonly fields: Readonly<Record<string, number | null | undefined>> }
export interface BoardSources {
  readonly now: number;
  readonly phase: string;
  /** Capacity rows of the op-phase ledger, oldest first (other row types may be passed — they are skipped). */
  readonly rows: readonly { readonly type: string; readonly at: string; readonly actor?: string; readonly fields?: Readonly<Record<string, number | null | undefined>> }[];
  /** The guardian's stage-slots.json (null = unread). */
  readonly slots: unknown;
  /** The knob value in force (desired › phase table › policies) and the desired row that set it, if any (null = unread). */
  readonly knob: (actor: string, name: string) => { readonly value: number; readonly desiredId: string | null; readonly desiredAt: string | null } | null;
  /** COS-CAP-CARD-LANE-MIX: the demand actor's own lane for this stage (GATE-DESK last-scale.json lane «pregate») — absent / null =
   *  the capacity row alone. The A's capacity row sums every lane it runs (GATE-DESK: pregate ⊕ pr-facts ⊕ sim-scene), so a stage
   *  with a lane reads its queue · running · needSlots from that lane, never the whole desk. */
  readonly lane?: (actor: string, stage: string) => LaneDemand | null;
  /** Active phase targets (e.g. landsPerHour, greensPerHour) used to detect stage starvation when queues are 0. */
  readonly targets?: { readonly landsPerHour?: number | null; readonly greensPerHour?: number | null } | null;
}
/** One demand lane of the stage's A (GATE-DESK scale tick lane row: queued · running · needSlots = slots short of the lane target). */
export interface LaneDemand { readonly queued: number; readonly running: number | null; readonly needSlots: number | null; readonly at: string }
export interface BoardStage {
  readonly id: string; readonly a: string;
  readonly demand: { readonly queue: number | null; readonly running: number | null; readonly queueAgeMin: number | null; readonly ratePerH: number | null; readonly executed: number | null; readonly failed: number | null; readonly at: string } | null;
  readonly supply: { readonly cap: number | null; readonly at: string | null } | null;
  readonly desired: { readonly actor: string; readonly name: string; readonly value: number; readonly desiredId: string | null } | null;
  readonly derived: { readonly waitPerSlot: number | null; readonly saturation: number | null; readonly failRate: number | null; readonly state: StageState; readonly why: string };
  /** desired knob above the observed cap: minutes since the desired row (0 = met · null = not measurable). */
  readonly lagMin: number | null;
  /** The stage's own lane in force (fresh) · absent = the capacity row's whole-actor numbers. */
  readonly lane?: LaneDemand;
}
export interface PipelineBoard { readonly v: 1; readonly at: string; readonly phase: string; readonly stages: readonly BoardStage[]; readonly balanceBreaches: readonly string[]; readonly supplyLagMaxMin: number | null; readonly worst: string | null }

const MS_PER_MINUTE = 60_000; // not-policy: one minute in ms (unit conversion)
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r2 = (x: number): number => Math.round(x * 100) / 100;

/** The newest capacity row of `actor` at or before `t` (rows oldest first). */
function demandAt(rows: BoardSources['rows'], actor: string, t: number): DemandRow | null {
  for (let i = rows.length - 1; i >= 0; i--) { const r = rows[i]!; if (r.type === 'capacity' && r.actor === actor && Date.parse(r.at) <= t && r.fields) return { at: r.at, actor, fields: r.fields }; }
  return null;
}
function slotsCap(slots: unknown, stage: string): { cap: number | null; at: string | null } | null {
  const s = obj(slots); const st = obj(obj(s.stages)[stage]);
  if (!Object.keys(st).length) return null;
  return { cap: n(st.cap), at: typeof s.at === 'string' ? s.at : null };
}

/** The state of one stage from one demand row and its cap (the contract's balance numbers). */
export function stageStateOf(b: Balance, d: DemandRow | null, cap: number | null, now: number): BoardStage['derived'] {
  if (!d || now - Date.parse(d.at) > b.silentAfterMin * MS_PER_MINUTE) return { waitPerSlot: null, saturation: null, failRate: null, state: 'silent', why: d ? `수요 행 ${Math.round((now - Date.parse(d.at)) / MS_PER_MINUTE)}분 없음(> ${b.silentAfterMin})` : '수요 행 없음' };
  const queue = n(d.fields.queue); const running = n(d.fields.running); const executed = n(d.fields.executed); const failed = n(d.fields.failed);
  const waitPerSlot = queue !== null && cap !== null ? r2(queue / Math.max(cap, 1)) : null;
  const saturation = running !== null && cap !== null && cap > 0 ? r2(running / cap) : null;
  const failRate = executed !== null && failed !== null && executed > 0 ? r2(failed / executed) : null;
  if (failRate !== null && executed! >= b.failingMinRuns && failRate >= b.failingRate) return { waitPerSlot, saturation, failRate, state: 'failing', why: `실패 ${failed}/${executed} ≥ ${b.failingRate}` };
  if (waitPerSlot !== null && waitPerSlot > b.waitPerSlotMax) {
    if (saturation !== null && saturation >= b.saturationMin) return { waitPerSlot, saturation, failRate, state: 'saturated', why: `대기 ${queue} ÷ 슬롯 ${cap} = ${waitPerSlot} > ${b.waitPerSlotMax} · 실행 ${running}/${cap}` };
    return { waitPerSlot, saturation, failRate, state: 'waiting', why: `대기 ${queue} ÷ 슬롯 ${cap} = ${waitPerSlot} > ${b.waitPerSlotMax} · 실행 ${running ?? '?'}/${cap} — 포화 아님(A 몫)` };
  }
  return { waitPerSlot, saturation, failRate, state: 'ok', why: waitPerSlot === null ? '대기·슬롯 모름' : `대기 ÷ 슬롯 ${waitPerSlot}` };
}

/** The stage's lane when fresh (not older than silent_after_min) · null = none / stale (the capacity row stands). */
function freshLane(c: PipelineContract, src: BoardSources, actor: string, stage: string): LaneDemand | null {
  const l = src.lane?.(actor, stage) ?? null;
  return l && Date.parse(l.at) <= src.now && src.now - Date.parse(l.at) <= c.balance.silentAfterMin * MS_PER_MINUTE ? l : null;
}
/** The capacity row with the lane's queue · running in place of the whole-actor sums (the rest — executed · failed · ceiling — stays). */
function withLane(d: DemandRow | null, lane: LaneDemand | null): DemandRow | null {
  return d && lane ? { ...d, fields: { ...d.fields, queue: lane.queued, running: lane.running ?? n(d.fields.running) } } : d;
}

export function foldPipelineBoard(c: PipelineContract, src: BoardSources): PipelineBoard {
  const stages: BoardStage[] = [];
  for (const id of c.order) {
    const s = c.stages.get(id)!;
    const lane = freshLane(c, src, s.demand, id);
    const d = withLane(demandAt(src.rows, s.demand, src.now), lane);
    const sup = s.supply.slotsStage ? slotsCap(src.slots, s.supply.slotsStage) : d ? { cap: n(d.fields.ceiling), at: d.at } : null;
    const cap = sup?.cap ?? null;
    const k = s.knob ? src.knob(s.knob.actor, s.knob.name) : null;
    const derived = stageStateOf(c.balance, d, cap, src.now);
    const lagMin = k && cap !== null ? (k.value > cap && k.desiredAt ? Math.round((src.now - Date.parse(k.desiredAt)) / MS_PER_MINUTE) : 0) : null;
    stages.push({ id, a: s.A,
      demand: d ? { queue: n(d.fields.queue), running: n(d.fields.running), queueAgeMin: n(d.fields.queue_age_min), ratePerH: n(d.fields.rate_per_h), executed: n(d.fields.executed), failed: n(d.fields.failed), at: d.at } : null,
      supply: sup, desired: k && s.knob ? { actor: s.knob.actor, name: s.knob.name, value: k.value, desiredId: k.desiredId } : null, derived, lagMin, ...(lane ? { lane } : {}) });
  }
  const waitBreaches = stages.filter(s => sustainedBalanceBreach(c, src, s.id)).map(s => s.id);
  const starved = waitBreaches.length === 0 ? starvedStage(c, stages, src.targets ?? null) : null;
  const breaches = starved ? [starved.id] : waitBreaches;
  const lags = stages.map(s => s.lagMin).filter((x): x is number => x !== null);
  const worst = [...stages].filter(s => s.derived.waitPerSlot !== null).sort((a, b) => b.derived.waitPerSlot! - a.derived.waitPerSlot!)[0];
  return { v: 1, at: new Date(src.now).toISOString(), phase: src.phase, stages, balanceBreaches: breaches, supplyLagMaxMin: lags.length ? Math.max(...lags) : null, worst: worst && worst.derived.waitPerSlot! > c.balance.waitPerSlotMax ? worst.id : starved ? starved.id : null };
}

/** COS-STAGE-STARVATION-IS-BREACH: when every stage has zero/non-breaching wait, output below target is still a balance breach.
 *  Returns the most under-supplied stage (lowest measured ratePerH / target, tie-broken by pipeline order), or null when not starved or unmeasured. */
function starvedStage(c: PipelineContract, stages: readonly BoardStage[], targets: BoardSources['targets']): BoardStage | null {
  const landTarget = targets?.landsPerHour ?? null;
  if (landTarget === null || !Number.isFinite(landTarget) || landTarget <= 0) return null;
  const land = stages.find(s => s.id === 'land');
  if (!land || land.derived.state === 'silent') return null;
  const landRate = land.demand?.ratePerH ?? null;
  if (landRate === null || landRate >= landTarget) return null;

  let best: BoardStage | null = null;
  let bestRatio = Infinity;
  for (const id of c.order) {
    const s = stages.find(st => st.id === id);
    if (!s || s.derived.state === 'silent') continue;
    const rate = s.demand?.ratePerH ?? null;
    const target = id === 'judge' ? (targets?.greensPerHour ?? landTarget) : landTarget;
    if (rate === null || !Number.isFinite(target) || target <= 0 || rate >= target) continue;
    const ratio = rate / target;
    if (ratio < bestRatio) {
      bestRatio = ratio;
      best = s;
    }
  }
  return best;
}

/** Did `pred` hold for the stage over the whole window ending now? The demand row in force at the window start and every row
 *  inside it (the cap = the current one — it moves only by the decisions this window is about). */
export function sustained(c: PipelineContract, src: BoardSources, stage: string, windowMin: number, pred: (d: BoardStage['derived']) => boolean): boolean {
  const s = c.stages.get(stage); if (!s) return false;
  const from = src.now - windowMin * MS_PER_MINUTE;
  const start = demandAt(src.rows, s.demand, from);
  if (!start) return false;
  const cap = s.supply.slotsStage ? slotsCap(src.slots, s.supply.slotsStage)?.cap ?? null : n(start.fields.ceiling);
  const inside = src.rows.filter(r => r.type === 'capacity' && r.actor === s.demand && r.fields && Date.parse(r.at) > from && Date.parse(r.at) <= src.now) as DemandRow[];
  // COS-CAP-CARD-LANE-MIX: the newest row reads the stage's lane (the same numbers the board shows); older rows have no lane history
  const lane = freshLane(c, src, s.demand, stage);
  const rows = [start, ...inside];
  if (lane) rows[rows.length - 1] = withLane(rows[rows.length - 1]!, lane)!;
  // each row judged at its own time (silent never applies inside the window — the rows are the evidence)
  return rows.every(d => pred(stageStateOf(c.balance, d, cap, Date.parse(d.at))));
}
/** COS KPI stage_balance_breaches: wait ÷ slot over the max for the whole sustain window. */
export function sustainedBalanceBreach(c: PipelineContract, src: BoardSources, stage: string): boolean {
  return sustained(c, src, stage, c.balance.sustainMin, d => d.waitPerSlot !== null && d.waitPerSlot > c.balance.waitPerSlotMax);
}

// ── COS: the stage capacity decision (one knob step · signed cap · else OP) ───────────────────────────────────────────────

export interface StageCapacityContext {
  /** The knob's phase-table / base value (what «relax» goes back to). */
  readonly baseOf: (actor: string, name: string) => number | null;
  /** The newest SIGNED resource plan's cap for the knob in this phase (null = none signed → OP). */
  readonly signedCapOf: (actor: string, name: string) => number | null;
  /** When COS last decided this stage (null = never) — one decision per sustain window. */
  readonly lastDecidedAt: (stage: string) => number | null;
}
export type StageCapacityDecision =
  | { readonly stage: string; readonly route: 'auto'; readonly action: 'raise' | 'relax'; readonly actor: string; readonly knob: string; readonly from: number; readonly to: number; readonly needSlots?: number; readonly why: string }
  | { readonly stage: string; readonly route: 'op'; readonly action: 'raise'; readonly actor: string; readonly knob: string; readonly from: number; readonly to: number; readonly cap: number | null; readonly needSlots?: number; readonly why: string }
  | { readonly stage: string; readonly route: 'op-cause'; readonly actor: string; readonly ratePerH: number; readonly target: number; readonly why: string }
  | { readonly stage: string; readonly route: 'owner'; readonly state: StageState; readonly owner: string; readonly why: string };

/** Pure: what COS does for each stage this tick. saturated (sustained) → one step up inside the signed cap (auto) · above it → OP ·
 *  failing / waiting / silent → the stage A / RUN-DOCTOR (never the knob) · ok and quiet (sustained) above the base → relax. */
export function decideStageCapacity(c: PipelineContract, board: PipelineBoard, src: BoardSources, ctx: StageCapacityContext): StageCapacityDecision[] {
  const out: StageCapacityDecision[] = [];
  for (const b of board.stages) {
    const s = c.stages.get(b.id)!;
    const st = b.derived.state;
    if (st === 'failing' || st === 'waiting' || st === 'silent') {
      out.push({ stage: b.id, route: 'owner', state: st, owner: st === 'silent' ? c.capsule.incidentOwner : s.A, why: `${b.id} ${st} — ${b.derived.why} · 상한 고정` });
      continue;
    }
    if (!s.knob || !b.desired) continue;
    const last = ctx.lastDecidedAt(b.id);
    if (last !== null && src.now - last < c.balance.sustainMin * MS_PER_MINUTE) continue;
    const cur = b.desired.value;
    if (st === 'saturated' && sustained(c, src, b.id, c.balance.sustainMin, d => d.state === 'saturated')) {
      // COS-CAP-CARD-LANE-MIX (12-18 22:33Z: card «필요 91» while the desk's pregate lane needed 2.49 · queued 21): a stage with its
      // own lane takes the slots it is short from that lane (the desk's needSlots) — one step on top of the knob in force, never
      // the whole desk queue ÷ wait. needSlots ≤ 0 = the lane is inside its target → no raise.
      const laneNeed = b.lane?.needSlots ?? null;
      if (laneNeed !== null && laneNeed <= 0) continue;
      const need = laneNeed !== null ? cur + Math.ceil(laneNeed)
        : b.demand?.queue !== null && b.demand?.queue !== undefined ? Math.ceil(b.demand.queue / c.balance.waitPerSlotMax) : cur + s.knob.step;
      const want = Math.min(s.knob.max ?? Infinity, laneNeed !== null ? need : Math.max(cur + s.knob.step, need));
      const cap = ctx.signedCapOf(s.knob.actor, s.knob.name);
      if (want <= cur) continue;
      const needNote = laneNeed !== null ? `필요 슬롯 +${laneNeed}(레인 ${b.id} 대기 ${b.lane!.queued})` : `필요 ${want}`;
      const needField = laneNeed !== null ? { needSlots: laneNeed } : {};
      if (cap !== null && cap > cur) {
        const to = Math.min(want, cap);
        out.push({ stage: b.id, route: 'auto', action: 'raise', actor: s.knob.actor, knob: s.knob.name, from: cur, to, ...needField, why: `${b.derived.why} · ${c.balance.sustainMin}분 포화 · ${needNote} → ${s.knob.actor}.${s.knob.name} ${cur}→${to}(서명 상한 ${cap})` });
        if (want > cap) out.push({ stage: b.id, route: 'op', action: 'raise', actor: s.knob.actor, knob: s.knob.name, from: to, to: want, cap, ...needField, why: `${b.id} 포화 — ${needNote} → ${want} > 서명 상한 ${cap}` });
      } else out.push({ stage: b.id, route: 'op', action: 'raise', actor: s.knob.actor, knob: s.knob.name, from: cur, to: want, cap, ...needField, why: `${b.id} 포화 ${c.balance.sustainMin}분 — ${needNote} → ${want} · 서명 상한 ${cap ?? '없음'}` });
      continue;
    }
    const base = ctx.baseOf(s.knob.actor, s.knob.name);
    if (st === 'ok' && base !== null && cur > base && b.desired.desiredId && sustained(c, src, b.id, c.balance.relaxAfterMin, d => d.waitPerSlot !== null && d.waitPerSlot < c.balance.relaxWaitPerSlot))
      out.push({ stage: b.id, route: 'auto', action: 'relax', actor: s.knob.actor, knob: s.knob.name, from: cur, to: base, why: `${b.id} 대기 ÷ 슬롯 < ${c.balance.relaxWaitPerSlot} ${c.balance.relaxAfterMin}분 → 국면 기본값 ${base}` });
  }
  for (const stageId of board.balanceBreaches) {
    if (out.some(d => d.stage === stageId)) continue;
    const last = ctx.lastDecidedAt(stageId);
    if (last !== null && src.now - last < c.balance.sustainMin * MS_PER_MINUTE) continue;
    const b = board.stages.find(st => st.id === stageId);
    const s = c.stages.get(stageId);
    if (!b || !s || b.derived.state === 'silent') continue;
    if (b.derived.waitPerSlot !== null && b.derived.waitPerSlot > c.balance.waitPerSlotMax) continue;
    const ratePerH = b.demand?.ratePerH ?? null;
    const target = stageId === 'judge' ? (src.targets?.greensPerHour ?? src.targets?.landsPerHour ?? null) : (src.targets?.landsPerHour ?? null);
    if (ratePerH === null || target === null || !Number.isFinite(target) || target <= 0 || ratePerH >= target) continue;
    out.push({
      stage: stageId,
      route: 'op-cause',
      actor: s.A,
      ratePerH,
      target,
      why: `${stageId} starved — waiting 0, output ${ratePerH}/h < target ${target}/h (most under-supplied stage, owner ${s.A})`,
    });
  }
  return out;
}

// ── capsule health (대표 12-02 17:0x «10시간 아무도 몰랐다») — the scale-out receipts → success ratio ⊕ fail streak ──────────────

export interface CapsuleHealth { readonly successRatio: number | null; readonly window: number; readonly failStreak: number; readonly lastError: string | null; readonly staleDropped?: number }
export function countedCapsule(r: { readonly doorOutcome?: { readonly outcomeClass?: unknown } | null }): boolean {
  const cls = r.doorOutcome?.outcomeClass;
  return cls !== 'infra' && cls !== 'scene-missing';
}

/** Pure: over the newest `window` receipts (oldest first in) — ok share · the consecutive failures at the end · the newest failure's summary.
 *  JUDGE-CAPSULE-RATIO-FRESH (12-14 · judge_capsule_success_ratio 0.36 «위반» for 6 h+ while no capsule ran since 03:37Z): with
 *  `fresh`, receipts finished before now − maxAgeMin are left out — none left = null («모름»), never yesterday's ratio as today's. */
export function capsuleHealth(receipts: readonly { readonly finishedAt?: unknown; readonly doorOutcome?: { readonly ok?: unknown; readonly summary?: unknown; readonly outcomeClass?: unknown } | null }[], window: number,
  fresh?: { readonly nowMs: number; readonly maxAgeMin: number }): CapsuleHealth {
  const sinceMs = fresh ? fresh.nowMs - fresh.maxAgeMin * 60_000 : null; // not-policy: unit conversion
  const recent = sinceMs === null ? receipts : receipts.filter(r => typeof r.finishedAt === 'string' && Date.parse(r.finishedAt) >= sinceMs);
  // CAPSULE-OUTCOME-CLASS: an infra refusal (busy slot · host refused) says nothing about the work — left out of the window
  const last = recent.filter(countedCapsule).slice(-window);
  // a judged «no» (pregate RED · pinned review verdict) is the capsule doing its job — it counts as success
  const done = (r: (typeof last)[number]): boolean => r.doorOutcome?.ok === true || r.doorOutcome?.outcomeClass === 'judged';
  const ok = last.filter(done).length;
  let streak = 0;
  for (let i = last.length - 1; i >= 0 && !done(last[i]!); i--) streak++;
  const err = [...last].reverse().find(r => !done(r))?.doorOutcome?.summary;
  return { successRatio: last.length ? r2(ok / last.length) : null, window: last.length, failStreak: streak, lastError: typeof err === 'string' ? err.slice(0, 160) : null,
    ...(sinceMs === null ? {} : { staleDropped: receipts.length - recent.length }) };
}

/** The capsule-failing incident step for one health reading: raise on a fail streak · resolve only on a real recent success ·
 *  nothing when the window holds no fresh receipt (review #46356 r1: a stale-only window has failStreak 0 — that is «모름», not
 *  «캡슐 성공», and must not resolve an open incident). */
export function capsuleIncidentStep(h: CapsuleHealth, failStreakIncident: number): 'raise' | 'resolve' | null {
  if (h.failStreak >= failStreakIncident) return 'raise';
  return h.window > 0 && h.failStreak === 0 ? 'resolve' : null;
}

/** «리뷰 포화 12/8 · 판정 실패 8/8 …» — the board in one line (situation · COS tick). */
export function boardLine(board: PipelineBoard): string {
  const label: Record<StageState, string> = { ok: '정상', waiting: '대기(안 돎)', saturated: '포화', failing: '실패', silent: '무응답' };
  return board.stages.map(s => `${s.id} ${label[s.derived.state]}${s.derived.waitPerSlot !== null ? ` ${s.derived.waitPerSlot}` : ''}`).join(' · ');
}
