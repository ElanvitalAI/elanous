// kit/stage-capacity — PIPELINE-STAGE-CAPACITY-OWNER (0.4.19 P0 · 대표 12-18 13:0x «출력 속도는 누가 측정하나» · 13:1x «TC 가 서브 조율자
// 헤드로 개입») — the pure fold of the stage throughput table. Policy = graphs/policies/stage-capacity.yaml (the only source).
// S: 12-18 lands 28 → 7/h and no organ raised a breach — hands submitted 0 pregates/h, review fell 48 → 4/h, the doctor read only the
//    land refusal ledger («merge conflict») and DSP · RUN-DOCTOR stayed green on latency KPIs with 9 idle hands.
// A: one fold per tick: readings (1st-class ledgers · live.ts) → conversion rates (6 h moving · clamp) → stage targets back-solved from
//    the land target → table rows (value vs target) → the front red (largest measured wait or unmeasured check share, then pipeline order)
//    → organ KPIs (primary = own stage throughput ≥ back-solved target) → capacity requests (resource → GUARDIAN · demand → COS → BRD)
//    → council minutes (cause · action · owner · due). Pure: no clock, no file.
// 세 얼굴: 관측 = the row live.ts writes (desired.jsonl ⊕ latest.json) / 판단 근거 = this fold over the policy / 수복과 인계 = the doctor's
//   prescription (front red → stage owner) ⊕ the organs' self-breach levers ⊕ the council Rx rows.

export type StageId = 'supply' | 'hands' | 'impl' | 'pregate' | 'review' | 'train' | 'cheap-check' | 'land' | 'judge' | 'rail-install';
export const STAGE_IDS: readonly StageId[] = ['supply', 'hands', 'impl', 'pregate', 'review', 'judge', 'train', 'cheap-check', 'land', 'rail-install'];
export type RateId = 'train_success' | 'review_pass' | 'pregate_green' | 'pr_lands' | 'hand_pr_cycle_h';
const RATE_IDS: readonly RateId[] = ['train_success', 'review_pass', 'pregate_green', 'pr_lands', 'hand_pr_cycle_h'];

export interface RateRule { readonly min: number; readonly max: number; readonly default: number }
/** queue in front of the stage piled = queue ≥ min ∧ (queue ≥ ratio × the target of `of` (default: the stage itself) ∨ oldest ≥ ageMin) */
export interface QueueRule { readonly min: number; readonly ratio: number; readonly of?: StageId; readonly ageMin?: number }
export interface StageRule { readonly id: StageId; readonly label: string; readonly unit: string; readonly domain: string; readonly owner: string; readonly queue: QueueRule; readonly doctorStage: string; readonly action: string }
/** `stage` = the organ's own stage for the upstream rule (default = fromStage): a front red BEFORE it suppresses the KPI (the organ's
 *  lever cannot move a number an earlier stage starves — 12-18 sim: TRAIN-MANAGER pulled ~40× in 6 h on upstream reds) */
export interface OrganKpiRule { readonly kpi: string; readonly dir: 'at_least' | 'at_most'; readonly fromStage?: StageId; readonly lands?: 'system'; readonly stage?: StageId; readonly violateAt?: number; readonly limit?: number }
/** Why the waiting work of a stage waits, and who can take that reason away. `owner` null = the ledgers do not say. */
export interface StageCause { readonly id: string; readonly label: string; readonly owner: string | null; readonly n: number; readonly detail?: string }
export interface CauseCount { readonly id: string; readonly n: number; readonly detail?: string }
/** `gap` = what could not be read, so the counts are not the whole */
export interface StageCauses { readonly of: number; readonly top: readonly StageCause[]; readonly gap?: string }
export type CauseCounts = Partial<Record<StageId, { readonly counts: readonly CauseCount[]; readonly gap?: string }>>;
/** The largest reason first · every reason tied for first place is named. */
export function causeLine(c: StageCauses): string {
  return c.top.filter(x => x.n === c.top[0]!.n).map(x => `${x.n}/${c.of} ${x.label}${x.detail ? `(${x.detail})` : ''} → ${x.owner ?? '주인 모름'}`).join(', ') + (c.gap ? ` [${c.gap}]` : '');
}

export interface StageCapacityPolicy {
  readonly causes: Readonly<Record<string, { readonly label: string; readonly owner: string | null }>>;
  readonly board: { loadLimit: number; railTarget: number; railOpenMaxMin: number; doors: Record<StageId, string> };
  readonly owner: string;
  readonly writer: string;
  readonly rates: { readonly windowH: number; readonly minSamples: number; readonly headcountExpansionCap: number; readonly claimablePerWorkingHand: number; readonly claimableCapPerLiveHand: number } & Readonly<Record<RateId, RateRule>>;
  readonly sources: { readonly outputTimeoutMs: number; readonly factsTailBytes: number; readonly deskTailBytes: number; readonly reviewTailBytes: number; readonly trainTailBytes: number; readonly pregateKind: string;
    readonly notAuthorRequesters: readonly string[]; readonly passVerdicts: readonly string[]; readonly maxSnapshotAgeMin: number; readonly handsUnseenMaxShare: number; readonly partialBelowLanded: number };
  readonly stages: readonly StageRule[];
  readonly onlyWhenLandBelowTarget: boolean;
  readonly organs: Readonly<Record<string, readonly OrganKpiRule[]>>;
  readonly reviewers: { readonly deadAfterMin: number; readonly assignedWindowMin: number };
  readonly requests: { readonly resourceTo: string; readonly demandTo: string; readonly demandNext: string; readonly resourceBound: Readonly<Partial<Record<StageId, string>>>; readonly dueMin: number };
  readonly council: { readonly everyMin: number; readonly slackMin: number; readonly chair: string; readonly attendees: readonly string[]; readonly agenda: readonly string[]; readonly dueMin: number; readonly tableMaxAgeMin: number; readonly tableLastResortMin: number };
}

const num = (v: unknown, at: string, errors: string[], positive = false): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || (positive ? v <= 0 : v < 0)) { errors.push(`${at}: ${positive ? 'a positive' : 'a non-negative'} number`); return NaN; }
  return v;
};
const str = (v: unknown, at: string, errors: string[]): string => {
  if (typeof v !== 'string' || !v.trim()) { errors.push(`${at}: a string`); return ''; }
  return v;
};
const ADDRESS = /^[A-Z][A-Z0-9-]*$/u;

/** liaison-map rnr domain → its A (an address) · null = no such domain. Owners are never written in the stage policy (대표 12-18 13:2x). */
export type DomainOwner = (domain: string) => string | null;

/** Parse the policy (refused with every reason · no invented default) — every owner resolved through `ownerOf` (liaison-map). */
export function parseStageCapacityPolicy(raw: unknown, ownerOf: DomainOwner): { policy: StageCapacityPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const d = (raw ?? {}) as Record<string, any>;
  if (d.schema !== 'stage-capacity@1') return { policy: null, errors: ['schema must be stage-capacity@1'] };
  const resolve = (domain: unknown, at: string): string => {
    const name = str(domain, at, errors);
    if (!name) return '';
    const a = ownerOf(name);
    if (!a || !ADDRESS.test(a)) { errors.push(`${at}: liaison-map rnr domain «${name}» has no single A address`); return ''; }
    return a;
  };
  const owner = resolve(d.owner_domain, 'owner_domain'); const writer = str(d.writer, 'writer', errors);
  const r = (d.rates ?? {}) as Record<string, any>;
  const rates: Record<string, unknown> = {
    windowH: num(r.window_h, 'rates.window_h', errors, true), minSamples: num(r.min_samples, 'rates.min_samples', errors),
    headcountExpansionCap: num(r.headcount_expansion_cap, 'rates.headcount_expansion_cap', errors),
    claimablePerWorkingHand: num(r.claimable_per_working_hand, 'rates.claimable_per_working_hand', errors, true),
    claimableCapPerLiveHand: num(r.claimable_cap_per_live_hand, 'rates.claimable_cap_per_live_hand', errors, true),
  };
  if (!Number.isSafeInteger(r.headcount_expansion_cap)) errors.push('rates.headcount_expansion_cap: integer required');
  for (const id of RATE_IDS) {
    const x = (r[id] ?? {}) as Record<string, unknown>;
    const rule = { min: num(x.min, `rates.${id}.min`, errors, true), max: num(x.max, `rates.${id}.max`, errors, true), default: num(x.default, `rates.${id}.default`, errors, true) };
    if (rule.min > rule.max || rule.default < rule.min || rule.default > rule.max) errors.push(`rates.${id}: min ≤ default ≤ max`);
    rates[id] = rule;
  }
  const s = (d.sources ?? {}) as Record<string, any>;
  const sources = {
    outputTimeoutMs: Math.max(1, Math.trunc(num(s.output_timeout_ms, 'sources.output_timeout_ms', errors, true))),
    factsTailBytes: num(s.facts_tail_bytes, 'sources.facts_tail_bytes', errors, true),
    deskTailBytes: num(s.desk_tail_bytes, 'sources.desk_tail_bytes', errors, true), reviewTailBytes: num(s.review_tail_bytes, 'sources.review_tail_bytes', errors, true),
    trainTailBytes: num(s.train_tail_bytes, 'sources.train_tail_bytes', errors, true), pregateKind: str(s.pregate_kind, 'sources.pregate_kind', errors),
    notAuthorRequesters: Array.isArray(s.not_author_requesters) ? s.not_author_requesters.map(String) : [],
    passVerdicts: Array.isArray(s.pass_verdicts) && s.pass_verdicts.length ? s.pass_verdicts.map(String) : (errors.push('sources.pass_verdicts: at least one'), []),
    maxSnapshotAgeMin: num(s.max_snapshot_age_min, 'sources.max_snapshot_age_min', errors, true),
    partialBelowLanded: num(s.partial_below_landed, 'sources.partial_below_landed', errors, true),
    handsUnseenMaxShare: num(s.hands_unseen_max_share, 'sources.hands_unseen_max_share', errors, true),
  };
  const stages: StageRule[] = [];
  for (const [i, x] of (Array.isArray(d.stages) ? d.stages : []).entries()) {
    const id = x?.id as StageId;
    if (!STAGE_IDS.includes(id)) { errors.push(`stages[${i}].id: one of ${STAGE_IDS.join(', ')}`); continue; }
    const o = resolve(x.domain, `stages[${i}].domain`);
    const q = (x.queue ?? {}) as Record<string, unknown>;
    const queue: QueueRule = { min: num(q.min, `stages[${i}].queue.min`, errors), ratio: num(q.ratio, `stages[${i}].queue.ratio`, errors),
      ...(q.age_min === undefined ? {} : { ageMin: num(q.age_min, `stages[${i}].queue.age_min`, errors, true) }),
      ...(q.of === undefined ? {} : STAGE_IDS.includes(q.of as StageId) ? { of: q.of as StageId } : (errors.push(`stages[${i}].queue.of: a stage id`), {})) };
    stages.push({ id, label: str(x.label, `stages[${i}].label`, errors), unit: str(x.unit, `stages[${i}].unit`, errors), domain: String(x.domain), owner: o, queue,
      doctorStage: str(x.doctor_stage, `stages[${i}].doctor_stage`, errors), action: str(x.action, `stages[${i}].action`, errors) });
  }
  if (stages.map(x => x.id).join() !== STAGE_IDS.join()) errors.push(`stages: exactly ${STAGE_IDS.join(' → ')} in this order`);
  const organs: Record<string, OrganKpiRule[]> = {};
  for (const [j, entry] of (Array.isArray(d.organs) ? d.organs : []).entries()) {
    const address = resolve(entry?.domain, `organs[${j}].domain`);
    if (!address) continue;
    const rows = entry.kpis;
    organs[address] ??= [];
    for (const [i, x] of (Array.isArray(rows) ? rows : []).entries()) {
      const k = x as Record<string, unknown>;
      const kpi = str(k.kpi, `organs.${address}[${i}].kpi`, errors);
      const dir = k.dir === 'at_least' || k.dir === 'at_most' ? k.dir : (errors.push(`organs.${address}[${i}].dir: at_least | at_most`), 'at_least' as const);
      const fromStage = k.from_stage === undefined ? undefined : STAGE_IDS.includes(k.from_stage as StageId) ? k.from_stage as StageId : (errors.push(`organs.${address}[${i}].from_stage: a stage id`), undefined);
      const violateAt = k.violate_at === undefined ? undefined : num(k.violate_at, `organs.${address}[${i}].violate_at`, errors, true);
      const limit = k.limit === undefined ? undefined : num(k.limit, `organs.${address}[${i}].limit`, errors);
      const stage = k.stage === undefined ? undefined : STAGE_IDS.includes(k.stage as StageId) ? k.stage as StageId : (errors.push(`organs.${address}[${i}].stage: a stage id`), undefined);
      if (k.lands !== undefined && k.lands !== 'system') errors.push(`organs.${address}[${i}].lands: system`);
      if (!fromStage && violateAt === undefined && limit === undefined && kpi !== 'working_hand_ratio' && kpi !== 'hand_prs_per_hour') errors.push(`organs.${address}[${i}]: from_stage or violate_at`);
      organs[address]!.push({ kpi, dir, ...(fromStage ? { fromStage } : {}), ...(stage ? { stage } : {}), ...(k.lands === 'system' ? { lands: k.lands } : {}), ...(limit !== undefined ? { limit } : {}), ...(violateAt !== undefined ? { violateAt } : {}) });
    }
  }
  // wait_causes: `domain` = who takes the reason away (liaison-map A) · `author` = the PR's own author, who has no address
  const causes: Record<string, { label: string; owner: string | null }> = {};
  for (const [id, x] of Object.entries((d.wait_causes ?? {}) as Record<string, Record<string, unknown>>))
    causes[id] = { label: str(x?.label, `wait_causes.${id}.label`, errors), owner: x?.author === true ? 'AUTHOR' : x?.unknown === true ? null : resolve(x?.domain, `wait_causes.${id}.domain`) };
  const rv = (d.reviewers ?? {}) as Record<string, unknown>;
  const rq = (d.requests ?? {}) as Record<string, any>;
  const c = (d.council ?? {}) as Record<string, any>;
  const policy: StageCapacityPolicy = {
    causes,
    board: {
      loadLimit: Math.min(1, num(d.board?.room_load_limit, 'board.room_load_limit', errors, true)),
      railOpenMaxMin: num(d.board?.rail_open_max_min, 'board.rail_open_max_min', errors),
      railTarget: Math.min(Number.MAX_SAFE_INTEGER, num(d.board?.rail_installs_per_hour, 'board.rail_installs_per_hour', errors, true)),
      doors: Object.fromEntries(STAGE_IDS.map(id => [id, str(d.board?.doors?.[id], 'board.doors.' + id, errors)])) as Record<StageId, string>,
    },
    owner, writer, rates: rates as StageCapacityPolicy['rates'], sources, stages,
    onlyWhenLandBelowTarget: d.verdict?.only_when_land_below_target !== false, organs,
    reviewers: { deadAfterMin: num(rv.dead_after_min, 'reviewers.dead_after_min', errors, true), assignedWindowMin: num(rv.assigned_window_min, 'reviewers.assigned_window_min', errors, true) },
    requests: { resourceTo: resolve(rq.resource_domain, 'requests.resource_domain'), demandTo: resolve(rq.demand_domain, 'requests.demand_domain'), demandNext: resolve(rq.demand_next_domain, 'requests.demand_next_domain'),
      resourceBound: (rq.resource_bound ?? {}) as Partial<Record<StageId, string>>, dueMin: num(rq.due_min, 'requests.due_min', errors, true) },
    council: { everyMin: num(c.every_min, 'council.every_min', errors, true), slackMin: num(c.slack_min, 'council.slack_min', errors), chair: owner,
      attendees: [], agenda: Array.isArray(c.agenda) ? c.agenda.map(String) : [],
      dueMin: num(c.due_min, 'council.due_min', errors, true), tableMaxAgeMin: num(c.table_max_age_min, 'council.table_max_age_min', errors, true),
      tableLastResortMin: num(c.table_last_resort_min ?? c.table_max_age_min, 'council.table_last_resort_min', errors, true) },
  };
  // attendees = chair ⊕ every resolved owner (stages · organ KPIs · requests) ⊕ also_domains — never a literal list
  const also = (Array.isArray(c.also_domains) ? c.also_domains : []).map((x: unknown, i: number) => resolve(x, `council.also_domains[${i}]`));
  const attendees = [...new Set([owner, ...also, ...stages.map(x => x.owner), ...Object.keys(organs), policy.requests.resourceTo, policy.requests.demandTo, policy.requests.demandNext].filter(Boolean))];
  (policy.council as { attendees: readonly string[] }).attendees = attendees;
  return errors.length ? { policy: null, errors } : { policy, errors };
}

/** What the live gatherer measured (null = unmeasured · never a made-up 0). Per-hour = the last 60 min. */
export interface FlowSample {
  queue?: number | null; running?: number | null; room?: number | null; waits?: number[]; endUnknown?: number;
  throughput?: number | null; hourlyTarget?: number; median?: number | null;
}
export interface StageReadings {
  /** reasons of the waiting work per stage (live.ts · causes.ts) · a stage that is absent has no ledger that says */
  readonly causes?: CauseCounts;
  readonly checks?: { total: number; unmeasured: number } | null;
  /** a stage whose ledger saw only part of its work: what it saw against what it should have (the number itself is null) */
  readonly partial?: Partial<Record<StageId, string>>;
  readonly flow?: Partial<Record<StageId, FlowSample>>;
  readonly claimable: number | null;
  readonly handsWorking: number | null;
  readonly handsLive: number | null;
  /** the pane snapshot's own split, when it is what the hands were counted from */
  readonly handsSeen?: { readonly live: number; readonly working: number; readonly unseen: number } | null;
  readonly idleWithWork: number | null;
  readonly idleWithWorkSeats?: readonly string[];
  readonly handOutput?: { prsPerHour: number | null; claimsPerHour: number; windowPrs: number | null } | null;
  readonly newBranchesPerHour?: number | null;
  readonly submitsPerHour: number | null;
  readonly pregateGreensPerHour: number | null;
  readonly pregateRedsPerHour: number | null;
  readonly pregateWaiting: number | null;
  readonly pregateRoom: number | null;
  readonly reviewRequestsPerHour: number | null;
  readonly reviewResultsPerHour: number | null;
  readonly trainTakenPerHour: number | null;
  readonly trainQueue?: number | null;
  /** LAND-KPI-TOTAL-AND-SYSTEM: every PR that reached main in the hour (git first-parent) · null = unmeasured, never the train's own count. */
  readonly landsPerHour: number | null;
  /** Of those, the ones the train and the single-PR lane merged themselves (train.jsonl) · null = the ledger does not cover the hour; judged against land-train.yaml#system_share_pct, never against the land target. */
  readonly systemLandsPerHour?: number | null;
  /** review waiting (requests with no result on that head ⊕ the doctor's review_waiting · train review waiting — the larger) */
  readonly reviewWaiting?: number | null;
  /** oldest waiting item per queue (min) · absent = not measured */
  readonly pregateOldestMin?: number | null;
  readonly reviewOldestMin?: number | null;
  /** train review asks with no review request row (대표 12-18 13:5x «요청 누락») · the oldest queued review asks (the lever's subjects) */
  readonly reviewMissing?: number | null;
  readonly reviewQueuedOldest?: readonly { readonly pr: number; readonly head: string; readonly ageMin: number }[];
  readonly refusalTop?: readonly { readonly cls: string; readonly n: number }[];
  /** window_h counts — the conversion rates' samples */
  readonly window: {
    readonly taken: number | null; readonly landed: number | null;
    readonly reviewResults: number | null; readonly reviewPassed: number | null; readonly reviewRework?: number | null;
    readonly pregateDone: number | null; readonly pregateGreen: number | null;
    /** the last closed pull requests read, those of them that ended in the window, and those that landed */
    readonly prsRead?: number | null; readonly prsEnded?: number | null; readonly prsLanded?: number | null;
    readonly submits: number | null; readonly handsWorkingMean: number | null;
  };
  /** reviewers seen assigned in the assigned window · last result time (ms) · null = never */
  /** `openSince` = the earliest assignment after the reviewer's last result (ms · null = none open) — r1n Ⓒ②: a reviewer is dead only when
   *  an assignment has waited ≥ dead_after_min with no result after it (a just-assigned reviewer and one with results before an old
   *  assignment only are not) · absent = not measured (never dead) */
  readonly reviewers: readonly { readonly reviewer: string; readonly assigned: number; readonly lastResultAt: number | null; readonly openSince?: number | null }[] | null;
}

export interface Rate { readonly reworkRate?: number; readonly value: number; readonly source: 'measured' | 'default'; readonly raw: number | null; readonly samples: number | null; readonly clamped: boolean }
export interface StageRow {
  readonly running?: number | null; readonly room?: number | null; readonly overload?: number | null;
  readonly pressureShare?: number;
  readonly waitP50Min?: number | null; readonly waitP90Min?: number | null;
  readonly throughputPerHour?: number | null; readonly targetPerHour?: number | null; readonly lever?: string;
  readonly id: StageId; readonly label: string; readonly unit: string; readonly owner: string; readonly doctorStage: string; readonly action: string;
  readonly value: number | null; readonly target: number | null;
  /** throughput below target (null = unmeasured) */
  readonly below: boolean | null;
  /** the queue in front · the piled line · its oldest item (min) */
  readonly queue: number | null; readonly queueNeed: number | null; readonly queueAgeMin: number | null;
  /** the bottleneck reading: below ∧ queue piled (null = below but the queue unmeasured) · starved = below with an empty queue (the cause is upstream) */
  readonly red: boolean | null; readonly starved: boolean;
  /** When staffing needs expansion, judge against live hands and send the capped target to GUARDIAN. */
  readonly unreachable?: string;
  readonly why: string;
  /** why its waiting work waits · absent = no ledger says */
  readonly causes?: StageCauses;
}
export interface OrganKpi { readonly actor: string; readonly kpi: string; readonly dir: 'at_least' | 'at_most'; readonly value: number | null; readonly target: number | null; readonly breached: boolean | null; readonly suppressed?: string }
export interface CapacityRequest { readonly to: string; readonly next?: string; readonly stage: StageId; readonly kind: 'resource' | 'demand'; readonly why: string }
export interface StageTable {
  readonly schema: 'stage-capacity-desired@1';
  readonly at: string; readonly owner: string; readonly writer: string;
  readonly landTarget: number;
  readonly rates: Readonly<Record<RateId, Rate>>;
  readonly stages: readonly StageRow[];
  /** verdict: front = highest pressure share during an emergency, otherwise first piled deficit · none piled → the front-most below stage (lands short) · clear = lands on target · held = a stage at or before
   *  the would-be front is unmeasured · unmeasured = lands unmeasured */
  readonly verdict: { readonly state: 'front' | 'clear' | 'held' | 'unmeasured'; readonly front: StageId | null; readonly unmeasured: readonly StageId[]; readonly line: string };
  /** When urgent pressure takes the board, preserve the ordered diagnosis for the doctor. */
  readonly throughputVerdict?: StageTable['verdict'];
  readonly organs: readonly OrganKpi[];
  readonly requests: readonly CapacityRequest[];
  readonly reviewers: { readonly dead: readonly string[]; readonly alive: readonly string[] } | null;
  readonly aux: Readonly<Record<string, number | null | readonly string[]>>;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (v: number, r: RateRule) => Math.min(r.max, Math.max(r.min, v));

/** What a target rests on, in words. The check servers are sized by tries, not by passes, so the check row says how many tries its target takes. */
const checkTries = (target: number | null, rates: Readonly<Record<RateId, Rate>>) => target === null ? null : round1(target / rates.pregate_green.value);
const rateSays = (r: Rate) => `${r.value}(${r.source === 'measured' ? `측정 ${r.samples}건` : '기본값'})`;

export function conversionRates(r: StageReadings, p: StageCapacityPolicy): Record<RateId, Rate> {
  const w = r.window;
  const ratio = (id: RateId, top: number | null, bottom: number | null): Rate => {
    const rule = p.rates[id];
    if (top === null || bottom === null || bottom < p.rates.minSamples || bottom <= 0) return { value: rule.default, source: 'default', raw: null, samples: bottom, clamped: false };
    const raw = top / bottom;
    const value = clamp(raw, rule);
    return { value: round1000(value), source: 'measured', raw: round1000(raw), samples: bottom, clamped: value !== raw };
  };
  const perHour = w.submits === null ? null : w.submits / p.rates.windowH;
  const cycleRule = p.rates.hand_pr_cycle_h;
  const cycle: Rate = w.handsWorkingMean === null || w.handsWorkingMean <= 0 || w.submits === null || w.submits < p.rates.minSamples || !perHour
    ? { value: cycleRule.default, source: 'default', raw: null, samples: w.submits, clamped: false }
    : (() => { const raw = w.handsWorkingMean / perHour; const value = clamp(raw, cycleRule); return { value: round1000(value), source: 'measured' as const, raw: round1000(raw), samples: w.submits, clamped: value !== raw }; })();
  return {
    train_success: ratio('train_success', w.landed, w.taken),
    review_pass: {
      ...ratio('review_pass', w.reviewPassed, w.reviewResults),
      ...(w.reviewResults && w.reviewResults >= p.rates.minSamples && w.reviewPassed !== null && w.reviewRework != null
        ? { reworkRate: w.reviewRework / w.reviewResults } : {}),
    },
    pregate_green: ratio('pregate_green', w.pregateGreen, w.pregateDone),
    pr_lands: ratio('pr_lands', w.prsLanded ?? null, w.prsEnded ?? null),
    hand_pr_cycle_h: cycle,
  };
}
const round1000 = (n: number) => Math.round(n * 1000) / 1000;
const rateUnknown = (r: Rate): boolean => r.source === 'default' || (r.clamped && r.raw === 0);

// TARGETS-COUNT-PRS-NOT-ATTEMPTS: a PR a train, a review or a check sends back is repaired and tried again; it is not implemented again. So a
// pass rate only raises the target of the row that counts tries: train loads and review results. The check row counts checks that passed and
// the implementation row counts PRs created (live.ts createdPrs), so neither target moves with the check's pass rate. The product of the three
// rates asked for 556 new PRs an hour for 50 landings (12-23): the stage was red whatever it did.
// Review throughput counts every attempt, including repeated failures. Each author-card
// result adds a submission; legacy ledgers without dispositions charge every failure.
// Cycle is working hand-hours per submit.
function capacityPlan(landTarget: number, rates: Readonly<Record<RateId, Rate>>, p: StageCapacityPolicy, handsLive: number | null) {
  const land = landTarget;
  const train = rateUnknown(rates.train_success) ? null : land / rates.train_success.value;
  const review = rateUnknown(rates.review_pass) ? null : land / rates.review_pass.value;
  const pass = rates.review_pass;
  const rework = pass.reworkRate ?? (1 - (pass.raw ?? pass.value));
  const pregate = review === null || rateUnknown(rates.pregate_green) ? null : land + review * rework;
  const impl = rateUnknown(rates.pr_lands) ? null : land / rates.pr_lands.value;
  const demand = review === null || impl === null || rateUnknown(rates.hand_pr_cycle_h) ? null : Math.ceil((impl + review * rework) * rates.hand_pr_cycle_h.value);
  const ceiling = handsLive === null ? null : handsLive + p.rates.headcountExpansionCap;
  const hands = ceiling === null || demand === null ? null : Math.min(demand, ceiling);
  // 12-18 hole ⑧: the loss-multiplied chain inflated claimable to ~110 — the hands alive can consume at most live × cap
  const backSolved = hands === null ? null : Math.ceil(hands * p.rates.claimablePerWorkingHand);
  const supply = backSolved !== null && handsLive !== null && handsLive > 0 ? Math.min(backSolved, Math.ceil(handsLive * p.rates.claimableCapPerLiveHand)) : backSolved;
  const targets = {
    supply,
    hands,
    impl: impl === null ? null : round1(impl),
    pregate: pregate === null ? null : round1(pregate),
    review: review === null ? null : round1(review),
    train: train === null ? null : round1(train),
    land,
  };
  return { targets, demand, ceiling, rework: pass.reworkRate };
}

export function stageTargets(landTarget: number, rates: Readonly<Record<RateId, Rate>>, p: StageCapacityPolicy, handsLive: number | null = null) {
  return capacityPlan(landTarget, rates, p, handsLive).targets;
}

const queueOf = (r: StageReadings, id: StageId): number | null => ({
  supply: r.handsLive !== null && r.handsWorking !== null ? Math.max(0, r.handsLive - r.handsWorking) : null,
  judge: r.flow?.judge?.queue ?? null, 'cheap-check': r.flow?.['cheap-check']?.queue ?? null, 'rail-install': r.flow?.['rail-install']?.queue ?? null,
  hands: r.claimable, impl: r.flow?.impl?.queue ?? r.handsWorking, pregate: r.pregateWaiting, review: r.reviewWaiting ?? null,
  train: r.trainQueue ?? null, land: r.trainQueue ?? null,
} as const)[id];
const queueAgeOf = (r: StageReadings, id: StageId): number | null => {
  if (id === 'pregate') return r.pregateOldestMin ?? null;
  if (id === 'review') return r.reviewOldestMin ?? null;
  if (id === 'judge' || id === 'cheap-check') {
    const waits = r.flow?.[id]?.waits?.filter(x => Number.isFinite(x) && x >= 0);
    return waits?.length ? Math.max(...waits) : null;
  }
  return null;
};

// STAGE-CAPACITY-TRAIN-COUNTS-LANDED (12-18 16:15 «train 1/31.6 · land 12/30»): `train.take` rows count only the train lane — the
// single-PR land graph claims GREEN cars off the same queue (7 of 15 lands in that hour) and a take is lumpy (6 cars at 06:04 landed
// at 06:20). Every PR that landed this hour was loaded by one of the two lanes, so the train stage moved at least the lands/h: the
// stage value is the larger of the two (a lower bound of take ∪ landed) — the train can no longer read redder than the land after it.
const trainLoadedPerHour = (r: StageReadings): number | null =>
  r.trainTakenPerHour === null ? r.landsPerHour : r.landsPerHour === null ? r.trainTakenPerHour : Math.max(r.trainTakenPerHour, r.landsPerHour);
const valueOf = (r: StageReadings, id: StageId): number | null => ({
  judge: r.flow?.judge?.throughput ?? null, 'cheap-check': null, 'rail-install': r.flow?.['rail-install']?.throughput ?? null,
  supply: r.claimable, hands: r.handsWorking, impl: r.submitsPerHour, pregate: r.pregateGreensPerHour,
  review: r.reviewResultsPerHour, train: trainLoadedPerHour(r), land: r.landsPerHour,
} as const)[id];

function reviewerLife(r: StageReadings, p: StageCapacityPolicy, nowMs: number): StageTable['reviewers'] {
  if (!r.reviewers) return null;
  const dead: string[] = []; const alive: string[] = [];
  for (const x of r.reviewers) {
    if (x.assigned < 1 || x.openSince === undefined) continue;
    const waited = x.openSince !== null && nowMs - x.openSince >= p.reviewers.deadAfterMin * 60_000;
    (waited ? dead : alive).push(x.reviewer);
  }
  return { dead: dead.sort(), alive: alive.sort() };
}

/** The resource-bound reading of a red stage (policy requests.resource_bound) — true = the owner cannot fix it with its own flow. */
function resourceBound(rule: string | undefined, r: StageReadings, life: StageTable['reviewers'], handsTarget: number | null): string | null {
  switch (rule) {
    case 'room_zero_with_waiting': return (r.pregateWaiting ?? 0) >= 1 && r.pregateRoom === 0 ? `pregate 대기 ${r.pregateWaiting} · room 0` : null;
    case 'dead_or_no_reviewer': return life && (life.dead.length || !life.alive.length) ? `리뷰어 죽음 ${life.dead.join(',') || '-'} · 산 리뷰어 ${life.alive.length}` : null;
    case 'live_hands_below_target': return handsTarget !== null && r.handsLive !== null && r.handsLive < handsTarget ? `살아 있는 손 ${r.handsLive} < 손 목표 ${handsTarget}` : null;
    default: return null;
  }
}

/** One fold: readings → the stage table (the desired row). */
export function foldStageTable(r: StageReadings, landTarget: number, p: StageCapacityPolicy, nowMs: number): StageTable {
  const rates = conversionRates(r, p);
  const { targets: planned, demand, ceiling: expansionCeiling, rework } = capacityPlan(landTarget, rates, p, r.handsLive);
  const basis = (id: StageId): string => id === 'impl' ? ` · 새 PR 중 착지하는 몫 ${rateSays(rates.pr_lands)}${rates.pr_lands.source === 'measured' && r.window.prsRead ? ` · 최근 닫힌 PR ${r.window.prsRead}건 가운데` : ''}`
    : id === 'pregate' ? ` · 필요한 검사 시도 ${checkTries(planned.pregate, rates)}/h = 통과 ${planned.pregate} ÷ 통과율 ${rateSays(rates.pregate_green)}` : '';
  const targets = { ...planned, judge: r.flow?.judge?.hourlyTarget ?? landTarget, 'cheap-check': null, 'rail-install': p.board.railTarget };
  const stages: StageRow[] = p.stages.map(s => {
    const value = valueOf(r, s.id);
    const target = targets[s.id];
    // QW-3: a stage whose target the live resource cannot reach (policy requests.resource_bound live_hands_below_target) is judged against
    // the live ceiling — 12-18 «working hands 22 < 250» made hands the front red for good and muted every later organ
    const ceiling = p.requests.resourceBound[s.id] === 'live_hands_below_target' && r.handsLive !== null && target !== null && r.handsLive < target ? r.handsLive : null;
    const unreachable = ceiling === null ? undefined : `목표 ${target} > 살아 있는 손 ${ceiling}(닿을 수 없음 — 판정은 ${ceiling} 기준 · 수호자 자원 요청)`;
    const below = value === null || target === null ? null : value < (ceiling ?? target);
    const queue = queueOf(r, s.id);
    const queueTarget = targets[s.queue.of ?? s.id];
    const queueNeed = queueTarget === null ? null : Math.max(s.queue.min, Math.ceil(s.queue.ratio * queueTarget));
    const queueAgeMin = queueAgeOf(r, s.id);
    const aged = s.queue.ageMin !== undefined && queueAgeMin !== null && queueAgeMin >= s.queue.ageMin;
    const piled = queue === null || queueNeed === null ? null : queue >= s.queue.min && (queue >= queueNeed || aged);
    const sample = r.flow?.[s.id];
    const room = s.id === 'pregate' ? r.pregateRoom : sample?.room ?? null;
    const running = sample?.running ?? null;
    const waits = (sample?.waits ?? []).filter(x => Number.isFinite(x) && x >= 0).sort((a,b) => a-b);
    const percentile = (q: number) => waits[Math.ceil(waits.length * q) - 1] ?? null;
    const stock = s.id === 'supply' || s.id === 'hands';
    const overload = s.id === 'pregate' && queue !== null && room !== null && (running !== null || queue > room * p.board.loadLimit)
      ? Math.max(0, queue + (running ?? 0) - Math.floor(room * p.board.loadLimit)) : null;
    const checks = s.id === 'pregate' ? r.checks : null;
    const blocked = checks && checks.total > 0 && checks.unmeasured > 0;
    const pressure = (overload ?? 0) > 0 || !!blocked;
    const waitP50Min = sample?.median ?? percentile(.5);
    // Compare median time spent waiting as a fraction of the reporting hour with the fraction of checks denied measurement.
    const waitShare = Math.min(1, Math.max(0, waitP50Min ?? 0) / 60); // not-policy: minutes per hour
    const pressureShare = Math.max(waitShare, blocked ? checks.unmeasured / checks.total : 0);
    const unknownPressure = s.id === 'pregate' && overload === null;
    const throughputRed = below === null ? null : below && piled;
    const red = pressure || throughputRed === true ? true : unknownPressure ? null : throughputRed;
    const starved = red === false && below === true && piled === false;
    const split = s.id === 'hands' && r.handsSeen ? ` · 본 손 ${r.handsSeen.live}(일하는 중 ${r.handsSeen.working}), 못 본 손 ${r.handsSeen.unseen}` : '';
    const q = queue === null || queueNeed === null ? '대기 ?' : `대기 ${queue}${queue >= queueNeed ? '≥' : '<'}${queueNeed}${queueAgeMin !== null ? ` · 가장 오래 ${queueAgeMin}분` : ''}`;
    const counts = [...r.causes?.[s.id]?.counts ?? []].filter(c => c.n > 0).sort((a, b) => b.n - a.n);
    const causes: StageCauses | undefined = counts.length ? { of: counts.reduce((n, c) => n + c.n, 0), ...(r.causes?.[s.id]?.gap ? { gap: r.causes[s.id]!.gap } : {}), top: counts.map(c => ({ ...c, label: p.causes[c.id]?.label ?? c.id, owner: p.causes[c.id]?.owner ?? null })) } : undefined;
    const owner = s.id === 'hands' && causes?.top[0]?.owner ? causes.top[0].owner : s.owner;
    const because = (r.partial?.[s.id] ? ` · ${r.partial[s.id]}` : '') + (causes ? ` · 까닭 ${causeLine(causes)}` : red ? ' · 까닭 모름(적힌 기록 없음)' : '');
    return { id: s.id, label: s.label, unit: s.unit, owner, doctorStage: s.doctorStage, action: blocked ? 'Check test-run capacity and retry unmeasured checks' : s.action, value, target, below,
      running, room, overload, pressureShare, waitP50Min, waitP90Min: percentile(.9),
      throughputPerHour: stock ? sample?.throughput ?? null : value, targetPerHour: stock ? targets.impl : target, lever: p.board.doors[s.id],
      queue, queueNeed, queueAgeMin, red, starved, ...(unreachable ? { unreachable } : {}),
      why: `${blocked ? `Test-run capacity: ${checks.unmeasured}/${checks.total} train checks unmeasured` : target === null && !pressure ? (s.id === 'cheap-check' ? `${s.label}: waiting ${queue ?? '?'} · oldest ${queueAgeMin ?? '?'} min · throughput unmeasured` : `${s.label} 목표 미측정${split}`) : pressure ? `Pregate queue ${queue} + running ${running ?? '?'} exceeds room ${room}` : unknownPressure && red === null ? 'Pregate pressure unmeasured' : value === null ? `${s.label} 미측정${split}` : `${s.label} ${round1(value)}${below ? ' < ' : ' ≥ '}${ceiling ?? target} ${s.unit}${split} · ${q}${starved ? ' (굶주림)' : ''}`}${because}`, ...(causes ? { causes } : {}) };
  }).map(row => ({ ...row, why: row.why + basis(row.id) }));
  const land = stages.find(s => s.id === 'land')!;
  let verdict: StageTable['verdict'];
  const unmeasured = stages.filter(s => s.value === null || s.target === null || (s.id === 'pregate' && s.red === null)).map(s => s.id);
  const urgent = stages.find(s => (s.overload ?? 0) > 0 || (s.id === 'pregate' && r.checks?.unmeasured));
  const ranked = stages.filter(s => s.red && s.pressureShare).sort((a, b) => b.pressureShare! - a.pressureShare!);
  // Only direct capacity evidence bypasses the normal land-target and missing-input guards.
  const pressure = urgent && (ranked[0] ?? urgent);
  if (land.value === null) verdict = { state: 'unmeasured', front: null, unmeasured, line: '착지/h 미측정 — 판정 없음' };
  else if (p.onlyWhenLandBelowTarget && !land.below) verdict = { state: 'clear', front: null, unmeasured, line: `착지 ${land.value}/h ≥ ${land.target} — 단계 판정 없음` };
  else {
    let held: StageId | null = null; let front: StageRow | null = null;
    // the front-most stage below its target with its queue piled (12-18 hole ⑧) · a below stage whose throughput or queue is unmeasured
    // in front of it holds the verdict · a starved stage (below · empty queue) is not red — its cause is upstream
    for (const s of stages) {
      if ((s.id === 'judge' || s.id === 'rail-install' || s.id === 'cheap-check') && !s.red) continue;
      if (s.value === null || s.red === null) { held ??= s.id; continue; }
      if (s.red) { front = s; break; }
    }
    if (front && held) verdict = { state: 'held', front: null, unmeasured, line: `가장 앞 빨강 후보 ${front.id} 앞에 미측정 ${held} — 판정 보류` };
    else if (front) verdict = { state: 'front', front: front.id, unmeasured, line: `가장 앞 빨강 = ${front.id}(${front.why}) → ${front.owner}` };
    else if (held) verdict = { state: 'held', front: null, unmeasured, line: `쌓인 단계 없음 · 미측정 ${held} — 판정 보류` };
    else {
      // r1n Ⓑ: no below stage has a piled queue → the front-most below stage (the source of the starvation) is the front red
      const i = stages.findIndex(x => x.below === true && x.id !== 'rail-install' && x.id !== 'judge');
      if (i >= 0) {
        const src = stages[i]!;
        stages[i] = { ...src, red: true, starved: false, why: `${src.why} · 쌓인 대기열 없음 → 가장 앞 미달` };
        verdict = { state: 'front', front: src.id, unmeasured, line: `가장 앞 빨강 = ${src.id}(가장 앞 미달 · 쌓인 대기열이 있는 미달 단계 없음 · ${stages[i]!.why}) → ${src.owner}` };
      } else verdict = { state: 'clear', front: null, unmeasured, line: '단계 모두 목표 이상' };
    }
  }
  const throughputVerdict = verdict;
  if (pressure) verdict = { state: 'front', front: pressure.id, unmeasured, line: pressure.why };
  const info = stages.filter(x => x.unreachable).map(x => `${x.id} ${x.unreachable}`);
  if (info.length) verdict = { ...verdict, line: `${verdict.line} · 정보: ${info.join(' · ')}` };
  const life = reviewerLife(r, p, nowMs);
  const organs: OrganKpi[] = [];
  for (const [actor, rules] of Object.entries(p.organs)) {
    for (const k of rules) {
      let value: number | null = null; let target: number | null = null;
      if (k.kpi === 'idle_with_work') { value = r.idleWithWork; target = (k.violateAt ?? 1) - 1; }
      else if (k.kpi === 'dead_reviewers') { value = life ? life.dead.length : null; target = (k.violateAt ?? 1) - 1; }
      else if (k.kpi === 'review_requests_missing') { value = r.reviewMissing ?? null; target = k.limit ?? (k.violateAt ?? 1) - 1; }
      else if (k.kpi === 'review_oldest_queued_min') { value = r.reviewOldestMin ?? null; target = k.limit ?? null; }
      else if (k.kpi === 'hand_prs_per_hour') { value = r.handOutput?.prsPerHour ?? null; target = targets.land; }
      else if (k.kpi === 'working_hand_ratio') {
        value = r.handsWorking !== null && r.handsLive ? round1000(r.handsWorking / r.handsLive) : null;
        target = r.handsLive && targets.hands !== null ? round1000(Math.min(1, targets.hands / r.handsLive)) : null;
      } else if (k.fromStage) { value = valueOf(r, k.fromStage); target = targets[k.fromStage]; }
      else if (k.violateAt !== undefined) target = k.dir === 'at_most' ? k.violateAt - 1 : k.violateAt;
      const own = k.stage ?? k.fromStage;
      const front = throughputVerdict.front;
      // a stage-throughput KPI breaches only on its OWN bottleneck (below ∧ queue piled): an earlier front red · or its own stages starved
      // (below with an empty queue — the cause is upstream) suppress it · its queue unmeasured = unmeasured (12-18 hole ⑧ ⊕ TC flow sim)
      const mine = [...new Set([k.stage, k.fromStage].filter((x): x is StageId => !!x))].map(id => stages.find(x => x.id === id)!);
      // TRAIN-MANAGER-COUNTS-ITS-OWN (12-24 «73 landed, the goal 50 is met» while the system had landed 16 and the hand line the rest): the
      // system's own landings are judged by themselves against its own line. Unread = the whole count can still prove a shortfall, never a met goal.
      const mineOnly = k.lands === 'system' && r.systemLandsPerHour !== undefined ? r.systemLandsPerHour : undefined;
      if (typeof mineOnly === 'number' && target !== null) {
        const row = stages.find(x => x.id === k.fromStage)!, short = mineOnly < target;
        const piled = row.queue === null || row.queueNeed === null ? null : row.queue >= row.queueNeed;
        organs.push({ actor, kpi: k.kpi, dir: k.dir, value: mineOnly, target, breached: !short ? false : piled ? true : null, ...(short && piled === false ? { suppressed: `starved:${row.id}` } : {}) });
        continue;
      }
      if (mineOnly === null && value !== null && target !== null && value >= target) value = null;
      const starved = mine.length > 0 && mine.some(x => x.starved) && !mine.some(x => x.red);
      // QW-3 (12-18 TRAIN-MANAGER 진단): an organ whose OWN stage is red (below ∧ its queue piled — 12-18 09:26Z train 10 < 56.6 · queue 25 ≥ 15)
      // is never suppressed by an earlier front — the jam in front of it is its own whatever happens upstream
      const ownRed = mine.some(x => x.red === true);
      const suppressed = !ownRed && own && front && STAGE_IDS.indexOf(front) < STAGE_IDS.indexOf(own) ? `upstream:${front}` : starved ? `starved:${mine.filter(x => x.starved).map(x => x.id).join(',')}` : undefined;
      const queueUnknown = mine.length > 0 && !mine.some(x => x.red) && mine.some(x => x.red === null);
      const breached = suppressed || queueUnknown || value === null || target === null ? null : k.dir === 'at_least' ? value < target : value > target;
      organs.push({ actor, kpi: k.kpi, dir: k.dir, value: value === null ? null : round1000(value), target, breached, ...(suppressed ? { suppressed } : {}) });
    }
  }
  const requests: CapacityRequest[] = [];
  const landShort = stages.find(x => x.id === 'land')?.below === true;
  for (const s of stages) {
    // #48004 r1 edge: an unreachable target keeps its GUARDIAN resource request while lands are short even when every live hand works
    if (s.red !== true && !(s.unreachable && landShort)) continue;
    const bound = s.overload || (s.id === 'pregate' && r.checks?.unmeasured) ? s.why : resourceBound(p.requests.resourceBound[s.id], r, life, targets.hands);
    if (bound) requests.push({ to: p.requests.resourceTo, stage: s.id, kind: 'resource', why: `${s.why} · 자원 묶임: ${bound}` });
    if (s.id === 'supply') requests.push({ to: p.requests.demandTo, next: p.requests.demandNext, stage: s.id, kind: 'demand', why: `${s.why} — 지시→칸 수요 공급` });
  }
  return {
    schema: 'stage-capacity-desired@1', at: new Date(nowMs).toISOString(), owner: p.owner, writer: p.writer, landTarget, rates, stages, verdict, organs, requests,
    ...(pressure ? { throughputVerdict } : {}),
    reviewers: life,
    aux: {
      checks_unmeasured: r.checks?.unmeasured ?? null, checks_total: r.checks?.total ?? null,
      hands_demand: demand, hands_expansion_ceiling: expansionCeiling,
      review_failure_rate: rates.review_pass.raw === null ? null : round1000(1 - rates.review_pass.raw),
      review_rework_rate: rework === undefined ? null : round1000(rework), hand_submits_per_hour: round1000(1 / rates.hand_pr_cycle_h.value),
      hand_claims_per_hour: r.handOutput?.claimsPerHour ?? null, hand_prs_window: r.handOutput?.windowPrs ?? null,
      hands_live: r.handsLive, idle_with_work: r.idleWithWork, idle_with_work_seats: [...(r.idleWithWorkSeats ?? [])],
      new_branches_per_hour: r.newBranchesPerHour ?? null, pregate_reds_per_hour: r.pregateRedsPerHour, pregate_waiting: r.pregateWaiting,
      pregate_tries_needed: checkTries(planned.pregate, rates),
      pregate_room: r.pregateRoom, review_requests_per_hour: r.reviewRequestsPerHour, train_queue: r.trainQueue ?? null,
      refusal_top: (r.refusalTop ?? []).slice(0, 5).map(x => `${x.cls}:${x.n}`),
      review_missing: r.reviewMissing ?? null, review_oldest_queued_min: r.reviewOldestMin ?? null,
      review_queued_oldest: (r.reviewQueuedOldest ?? []).map(x => `${x.pr}@${x.head.slice(0, 12)}:${x.ageMin}m`),
    },
  };
}

/** The organ's flow read (self-breach door) from the table · null = no such KPI for the actor. */
export function organFlow(t: StageTable, actor: string, kpi: string): { kpi: string; dir: 'at_least' | 'at_most'; value: number | null; target: number; held?: string; front?: 'land'; frontHeld?: true } | null {
  const k = t.organs.find(o => o.actor === actor.toUpperCase() && o.kpi === kpi);
  // suppressed (an earlier stage is the front red) = unmeasured for the door → act 0
  // r1n Ⓒ①: a KPI the table could not judge (breached null — unmeasured value · unmeasured queue · suppressed) reaches the door as
  // unmeasured (value null → the door acts 0), never as its raw value
  if (!k || k.target === null) return null;
  // A measured implementation rate with an unknown target cannot rule out upstream pressure from missing PR counts.
  // Preserve the independent train shortfall path when implementation itself has no reading.
  const impl = t.stages.find(s => s.id === 'impl');
  if (t.verdict.state === 'held' && t.rates.pr_lands.samples === null && impl?.value != null && impl.target === null && k.actor === 'TRAIN-MANAGER' && k.kpi === 'train_throughput')
    return { kpi: k.kpi, dir: k.dir, value: null, target: k.target, held: `unmeasured:${t.verdict.unmeasured.join(',')}` };
  // QW-3: the reason a KPI reaches the door unjudged rides along (the door's held row) · a judged KPI has no held field (shape unchanged)
  return k.breached === null ? { kpi: k.kpi, dir: k.dir, value: null, target: k.target, held: k.suppressed ?? (k.value === null ? 'unmeasured' : 'queue unmeasured') }
    : { kpi: k.kpi, dir: k.dir, value: k.value, target: k.target, ...(k.actor === 'TRAIN-MANAGER' && k.kpi === 'train_throughput' ? (t.verdict.front === 'land' ? { front: 'land' as const } : t.verdict.state === 'held' ? { frontHeld: true as const } : {}) : {}) };
}

function handSupplyLine(t: StageTable, output: OrganKpi): string {
  return `${output.actor} handoffs/h ${output.value ?? '?'}/${output.target ?? '?'} · claims/h ${t.aux.hand_claims_per_hour ?? '?'} · live hands ${t.aux.hands_live ?? '?'}`;
}

/** One text line (doctor report · council minutes). */
export function tableLine(t: StageTable): string {
  const cell = (s: StageRow) => `${s.id} ${s.value === null ? '?' : round1(s.value)}/${s.target ?? '?'}${s.red ? '🔴' : s.starved ? '⚪' : s.red === false ? '' : '❔'}[${s.queue ?? '?'}]`;
  const output = t.organs.find(k => k.kpi === 'hand_prs_per_hour');
  const supply = output ? ` · ${handSupplyLine(t, output)}` : '';
  return `${t.stages.map(cell).join(' → ')} · ${t.verdict.line}${supply}`;
}

/** Council minutes: one row per red stage ⊕ per breached organ KPI ⊕ per capacity request — cause · action · owner · due. */
export interface MinutesRow { readonly subject?: readonly string[]; readonly key: string; readonly stage: StageId | null; readonly owner: string; readonly next: readonly string[]; readonly cause: string; readonly action: string; readonly kpi: string; readonly verify: string; readonly due: string }
export function councilMinutes(t: StageTable, p: StageCapacityPolicy, nowMs: number): MinutesRow[] {
  const due = new Date(nowMs + p.council.dueMin * 60_000).toISOString();
  const out: MinutesRow[] = [];
  const met = (kpi: string) => `probe:file:stage-capacity/latest.json#met.${kpi}>=1`;
  for (const s of t.stages) {
    if (s.red !== true) continue;
    const front = t.verdict.front === s.id;
    out.push({ key: `stage:${s.id}`, stage: s.id, owner: s.owner, next: [p.owner], cause: `${front ? 'Front red · ' : ''}${s.why}`, action: s.overload ? `Request pregate room via ${s.lever}` : s.action, kpi: `stage_${s.id}_throughput`, verify: met(`stage_${s.id}`), due });
  }
  for (const k of t.organs) {
    if (k.breached !== true) continue;
    const subject = k.kpi === 'review_oldest_queued_min' ? (t.aux.review_queued_oldest as readonly string[] | undefined) ?? [] : [];
    const context = k.kpi === 'hand_prs_per_hour' ? ` · ${handSupplyLine(t, k)}` : '';
    out.push({ ...(subject.length ? { subject } : {}), key: `organ:${k.actor}:${k.kpi}`, stage: null, owner: k.actor, next: [p.owner], cause: `${k.actor} ${k.kpi} ${k.value} (목표 ${k.dir === 'at_least' ? '≥' : '≤'} ${k.target})${context}`, action: `${k.kpi} 위반 — 자기 레버(self-breach-levers.yaml)를 당기고 결과를 원장에 남긴다`, kpi: k.kpi, verify: met(organMetKey(k.actor, k.kpi)), due });
  }
  for (const q of t.requests) {
    out.push({ key: `request:${q.kind}:${q.stage}`, stage: q.stage, owner: q.to, next: q.next ? [q.next] : [p.owner], cause: q.why, action: q.kind === 'resource' ? 'Check available slots and expand capacity within policy' : `칸 수요 공급 — ${q.next ?? ''} 로 지시→칸`, kpi: `stage_${q.stage}_throughput`, verify: met(`stage_${q.stage}`), due });
  }
  return out;
}

/** `met` key of an organ KPI (one JSON-path segment) */
export const organMetKey = (actor: string, kpi: string) => `${actor.toLowerCase().replace(/-/gu, '_')}_${kpi}`;

/** The machine-readable «met» map latest.json carries (verify probes read it): stage_<id> · <actor>_<kpi> → 1 met · 0 not · absent unmeasured. */
export function metMap(t: StageTable): Record<string, number> {
  const out: Record<string, number> = {};
  // #48004 r1 edge: an unreachable target is not met (the resource request's verify must not pass without the resource)
  for (const s of t.stages) if (s.red !== null || s.below === true) out[`stage_${s.id}`] = s.red || s.below || s.unreachable ? 0 : 1;
  for (const k of t.organs) if (k.breached !== null) out[organMetKey(k.actor, k.kpi)] = k.breached ? 0 : 1;
  return out;
}
