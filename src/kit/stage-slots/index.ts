// STAGE-SLOTS-BY-PRESSURE (대표 11-29 21:1x «각 단계 부하에 따라 조절하면 된다» · 21:2x «수호자가 랜딩 슬롯부터 · 발행 슬롯까지 종합» ·
// 21:3x «리뷰·랜딩·발행·구현·테스트 슬롯 — 하나하나 늘려 나가자») — «pressure → stage cap», one fold for every stage. Pure (no IO).
//
// S: the land graph's slot count was a fixed config number (land.graph.slots); at 20:59 Claude OP raised it 4 → 8 by hand with
//    19 PRs waiting for a slot. The land-time ratchet preflight ran on one remote host (LAND_RATCHET_HOST literal · fallback
//    the next literal), so more slots would only pile more checks on that one host.
// C: nobody owned the number — the land graph consumes it, the guardian owns the hosts and the budget, and nothing tied the
//    slot count to the queue, to the conflicts it causes or to the hosts that must run the checks.
// Q: one rule, read from YAML, that grows the slots while the queue waits, shrinks them when same-file conflicts climb, never
//    passes the remote hosts' free slots or the GitHub budget — and opens / closes the remote land lane with it?
// A: ① signals = one row per consumer tick (waiting · conflicts · landed · cap) ② planStageCap = sustained waiting ÷ cap over
//    the target → +step_up · conflict rate over the target → −step_down · cooldown · floor / ceiling · gh budget blocks up ·
//    the lane's room caps it ③ planRemoteLane = the registry's hosts × min(slots_per_host, free host-slot leases), the least
//    busy first, only as many as the cap needs · an open host that drops out closes and is named (incident) ④ ratchetOrder =
//    which lane host checks the n-th land of a tick.
// 세 얼굴: 관측 = {stateRoot}/loop-agents/guardian/stage-slots.json (cap · why · lane · KPI 착지 슬롯 대기 p50) · 판단 근거 = the
//          consumer's signal rows ⊕ the world registry ⊕ the RES host-slot ledger ⊕ the gh-governor ledger ⊕ the YAML · 수복과 인계 =
//          the land graph reads the cap and the ratchet host order each tick · a dropped lane host = one incident to the guardian.
//
// Stage wiring is declared in graphs/policies/stage-slots.yaml. The fleet conductor consumes the author cap on every write pass.
// STAGE-SLOTS-AUTO (CEO 11-30 17:5x «리뷰 슬롯, 랜딩 슬롯도 알아서 · 시간당 목표수만 정하면 알아서 다 돌아가야 한다»): ① a busy consumer
// (its tick holds the lock) gets a carried row, so a 40-min land is not «silence» ② no signal → the last judged cap or start, never
// the floor · silence ≥ silence.incident_after_min = one incident to the stage owner ③ review wired (waiting · in flight · overload ·
// review-mix account bound) ④ behind the hourly target (graphs/policies/throughput-targets.yaml) with a queue → a lower up bar and a
// step sized by the queue.

import type { FastWindow } from './fast.js';

const MIN = 60_000; // not-policy: one minute in ms (unit conversion)
const round2 = (n: number): number => Math.round(n * 100) / 100;

export const STAGES = ['review', 'land', 'release', 'impl', 'test', 'author'] as const;
export type Stage = typeof STAGES[number];

// ── policy ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RemoteLanePolicy {
  /** kit/resource-facts route purpose whose hosts form the lane (the land-time preflight hosts). */
  readonly routePurpose: string;
  /** Fixed land slots per host · null = MEASURED (LAND-SLOTS-NO-FIXED-BOUNDS): ⌊ncpu × headroom − load1⌋ from the guardian's host facts. */
  readonly slotsPerHost: number | null;
  /** The guardian's scale_headroom (load/ncpu a host takes new work under) — the live side fills it · null = unknown. */
  readonly headroom: number | null;
  /** LAND-LANE-ROOM-BY-CAPACITY: a host whose load is not measured now but whose core count is known gives ⌊ncpu × this⌋
   *  (at least 1) instead of a flat 1 · null = not declared (1). YAML remote_lane.unmeasured_cpu_share. */
  readonly unmeasuredCpuShare?: number | null;
  /** Fixed fallback for an unmeasured host, when explicitly set by the stage policy. */
  readonly unmeasuredSlotsPerHost?: number | null;
  /** LAND-SLOTS-CAPACITY-ROOM (대표 12-07 10:0x «슬롯 가득 → 스케일아웃 · 왜 자동 조정이 안 되나»): what a measured host gives.
   *  `free` = ⌊ncpu × headroom − load1⌋ (its free cores now · the old rule) · `capacity` = ⌊ncpu × headroom⌋ while the host is under
   *  the guardian's overload line (load1 ÷ ncpu ≤ overloadLine), 0 over it. The free rule was self-referential for the land lane:
   *  the train's own remote tsc checks raise load1 → the room falls → the cap falls (28 → 4 → 6 in 40 min, 12-06 22:53–00:28Z)
   *  while the remote host's own RAM slot probe (graphs/policies/land-checks-remote.yaml slots) already admits each check.
   *  YAML remote_lane.room_basis · absent = free. */
  readonly roomBasis?: 'free' | 'capacity';
  /** The guardian's overload line (load ÷ ncpu · graphs/loop-agents/guardian/agent.yaml host_load_per_cpu_max) — the live side
   *  fills it · null = unknown (the capacity basis then falls back to the free rule). */
  readonly overloadLine?: number | null;
  readonly minOpenHosts: number;
  readonly incidentSeverity: string;
}
export interface StageCapPolicy {
  /** ceiling Infinity = no fixed bound (the lane room and the GitHub budget bound it · LAND-SLOTS-NO-FIXED-BOUNDS). */
  readonly start: number; readonly floor: number; readonly ceiling: number;
  /** stepUp null = one jump to ⌈waiting ÷ wait_per_slot_up⌉ · stepDown null = cap × (1 − conflict rate) at once. */
  readonly waitPerSlotUp: number; readonly sustainMin: number; readonly stepUp: number | null;
  readonly conflictRateDown: number; readonly conflictWindowMin: number; readonly conflictMinAttempts: number; readonly stepDown: number | null;
  readonly cooldownMin: number; readonly signalMaxAgeMin: number;
  readonly conflictClasses: readonly string[];
  readonly ghMinShareLeft: number;
  /** Land only: the remote land lane (null for a stage without hosts). */
  readonly remoteLane: RemoteLanePolicy | null;
  /** Signal silence (no row for this long) → one incident to `owner` (resolved when rows come back). */
  readonly silence: { readonly incidentAfterMin: number; readonly owner: string; readonly severity: string };
  /** Target link: the stage's hourly output below target × gapRatio and units still waiting at a full cap → the slots are the
   *  binding bottleneck — the up rule then fires at waiting ÷ slots > waitPerSlotUp and steps by the queue. */
  /** holdDown (SLOTS-SMART-MERGE-AWARE): behind the target with a queue → the down rule never shrinks (fewer slots cannot raise the
   *  hourly output · a loss goes to the author's case either way). */
  /** stepUpOnQueue (STAGE-SLOTS-TEST-CAP-FLOOR): behind the target with any unit waiting for the sustain window → step up whatever
   *  waiting ÷ slots says (a far-behind stage with a queue never holds) · absent = false. */
  readonly behind: { readonly gapRatio: number; readonly waitPerSlotUp: number; readonly target: 'lands_per_hour' | 'greens_per_hour'; readonly holdDown: boolean; readonly stepUpOnQueue?: boolean };
  /** Review only: concurrent reviews per unblocked reviewer half (graphs/policies/review-mix.yaml terra · claude-acp). */
  readonly perReviewerSlots: number | null;
  /** PIPELINE-RNR-ONE-STREAM: the knob whose value in force is this stage's ceiling (COS decides it · graphs/contracts/pipeline.yaml
   *  stage knob) · null = the literal `ceiling` above. The live side reads it through the op-phase overlay (fail-open: the literal). */
  readonly ceilingKnob?: { readonly actor: string; readonly name: string } | null;
}
export interface StageSlotsPolicy {
  /** A wired stage's numbers · null = «미배선» (not connected yet). */
  readonly stages: Readonly<Record<Stage, StageCapPolicy | null>>;
  readonly snapshotMaxAgeMin: number;
  readonly kpiWindowMin: number;
  readonly signalsKeepRows: number;
}

/** Parse graphs/policies/stage-slots.yaml. Missing / invalid values of a wired stage throw — no invented numbers. */
export function parseStageSlotsPolicy(doc: unknown): StageSlotsPolicy {
  const v = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  const stagesDoc = (v.stages && typeof v.stages === 'object' ? v.stages : {}) as Record<string, unknown>;
  const num = (obj: Record<string, unknown> | undefined, key: string, path: string, min: number, max = Infinity): number => {
    const n = obj?.[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`stage-slots policy: invalid ${path}`);
    return n;
  };
  const str = (obj: Record<string, unknown> | undefined, key: string, path: string): string => {
    const s = obj?.[key];
    if (typeof s !== 'string' || !s.trim()) throw new Error(`stage-slots policy: invalid ${path}`);
    return s.trim();
  };
  const stages = {} as Record<Stage, StageCapPolicy | null>;
  for (const stage of STAGES) {
    const s = stagesDoc[stage] as Record<string, unknown> | undefined;
    if (stage === 'author' && s === undefined) { stages[stage] = null; continue; } // Older deployed policy.
    if (!s || typeof s !== 'object') throw new Error(`stage-slots policy: stages.${stage} missing (declare it, wired: false when not connected)`);
    if (s.wired !== true) { stages[stage] = null; continue; }
    const p = `stages.${stage}`;
    const lane = s.remote_lane as Record<string, unknown> | undefined;
    const sil = s.silence as Record<string, unknown> | undefined;
    const beh = s.behind_target as Record<string, unknown> | undefined;
    const target = beh?.target;
    if (target !== 'lands_per_hour' && target !== 'greens_per_hour') throw new Error(`stage-slots policy: invalid ${p}.behind_target.target`);
    const classes = s.conflict_classes;
    if (!Array.isArray(classes) || !classes.every((c) => typeof c === 'string' && c)) throw new Error(`stage-slots policy: invalid ${p}.conflict_classes`);
    // LAND-SLOTS-NO-FIXED-BOUNDS (대표 12-01 10:3x «제약은 기본적으로 없애주세요»): ceiling · floor · step_up · step_down · sustain_min ·
    // cooldown_min are optional. Absent → no ceiling (Infinity) · floor 1 · proportional steps · one signal period
    // (signal_period_min, then required) for both the sustain and the cooldown.
    const opt = (key: string, min: number, max = Infinity): number | null => (s[key] === undefined ? null : num(s, key, `${p}.${key}`, min, max));
    const period = opt('signal_period_min', 1);
    const timed = (key: string): number => {
      const v = opt(key, 0);
      if (v !== null) return v;
      if (period === null) throw new Error(`stage-slots policy: invalid ${p}.${key} (or declare signal_period_min)`);
      return period;
    };
    const cap: StageCapPolicy = {
      // not-policy: floor 1 when absent = «a queue always gets a slot» (0 would stop landing · not a tuning number).
      start: num(s, 'start', `${p}.start`, 0), floor: opt('floor', 0) ?? 1, ceiling: opt('ceiling', 1) ?? Infinity,
      waitPerSlotUp: num(s, 'wait_per_slot_up', `${p}.wait_per_slot_up`, 0), sustainMin: Math.max(1, timed('sustain_min')), stepUp: opt('step_up', 1),
      conflictRateDown: num(s, 'conflict_rate_down', `${p}.conflict_rate_down`, 0, 1), conflictWindowMin: num(s, 'conflict_window_min', `${p}.conflict_window_min`, 1),
      conflictMinAttempts: num(s, 'conflict_min_attempts', `${p}.conflict_min_attempts`, 1), stepDown: opt('step_down', 1),
      cooldownMin: timed('cooldown_min'), signalMaxAgeMin: num(s, 'signal_max_age_min', `${p}.signal_max_age_min`, 1),
      conflictClasses: classes as string[], ghMinShareLeft: num(s, 'gh_min_share_left', `${p}.gh_min_share_left`, 0, 1),
      remoteLane: lane === undefined ? null : {
        routePurpose: str(lane, 'route_purpose', `${p}.remote_lane.route_purpose`),
        slotsPerHost: lane.slots_per_host === undefined ? null : num(lane, 'slots_per_host', `${p}.remote_lane.slots_per_host`, 1), headroom: null,
        unmeasuredCpuShare: lane.unmeasured_cpu_share === undefined ? null : num(lane, 'unmeasured_cpu_share', `${p}.remote_lane.unmeasured_cpu_share`, 0, 1),
        ...(lane.unmeasured_slots_per_host === undefined ? {} : { unmeasuredSlotsPerHost: num(lane, 'unmeasured_slots_per_host', `${p}.remote_lane.unmeasured_slots_per_host`, 1) }),
        roomBasis: (() => { const b = lane.room_basis; if (b === undefined) return 'free' as const; if (b !== 'free' && b !== 'capacity') throw new Error(`stage-slots policy: invalid ${p}.remote_lane.room_basis`); return b; })(),
        overloadLine: null,
        minOpenHosts: num(lane, 'min_open_hosts', `${p}.remote_lane.min_open_hosts`, 0), incidentSeverity: str(lane, 'incident_severity', `${p}.remote_lane.incident_severity`),
      },
      silence: { incidentAfterMin: num(sil, 'incident_after_min', `${p}.silence.incident_after_min`, 1), owner: str(sil, 'owner', `${p}.silence.owner`), severity: str(sil, 'severity', `${p}.silence.severity`) },
      behind: { gapRatio: num(beh, 'gap_ratio', `${p}.behind_target.gap_ratio`, 0, 1), waitPerSlotUp: num(beh, 'wait_per_slot_up', `${p}.behind_target.wait_per_slot_up`, 0), target,
        holdDown: (() => { const h = beh?.hold_down; if (h === undefined) return false; if (typeof h !== 'boolean') throw new Error(`stage-slots policy: invalid ${p}.behind_target.hold_down`); return h; })(),
        ...(() => { const q = beh?.step_up_on_queue; if (q === undefined) return {}; if (typeof q !== 'boolean') throw new Error(`stage-slots policy: invalid ${p}.behind_target.step_up_on_queue`); return { stepUpOnQueue: q }; })() },
      perReviewerSlots: stage === 'review' ? num(s, 'per_reviewer_slots', `${p}.per_reviewer_slots`, 1) : null,
      ceilingKnob: (() => {
        const k = s.ceiling_knob as Record<string, unknown> | undefined;
        if (k === undefined) return null;
        return { actor: str(k, 'actor', `${p}.ceiling_knob.actor`).toUpperCase(), name: str(k, 'name', `${p}.ceiling_knob.name`) };
      })(),
    };
    if (stage === 'land' && !cap.remoteLane) throw new Error(`stage-slots policy: invalid ${p}.remote_lane.route_purpose`);
    if (cap.floor > cap.ceiling) throw new Error(`stage-slots policy: ${p}.floor above ceiling`);
    if (cap.start < cap.floor || cap.start > cap.ceiling) throw new Error(`stage-slots policy: ${p}.start outside floor..ceiling`);
    stages[stage] = cap;
  }
  return {
    stages,
    snapshotMaxAgeMin: num(v, 'snapshot_max_age_min', 'snapshot_max_age_min', 1),
    kpiWindowMin: num(v, 'kpi_window_min', 'kpi_window_min', 1),
    signalsKeepRows: num(v, 'signals_keep_rows', 'signals_keep_rows', 1),
  };
}

// ── sustained pressure (the shared «every sample of the window over the target» fold) ─────────────────────────────────

/**
 * Sustained = an anchor sample at least `windowMin` old (at most `maxGapMin` before the window start, or bridged across
 * `start` by a `carried` row emitted while a long tick held the lock), no unbridged gap between consecutive samples longer
 * than `maxGapMin` since it (a silent signal breaks the run), and every one of those samples passes `over`.
 * The hand pool's up rule (kit/hand-pool-scale planPoolScale) and every stage cap use this one fold.
 */
export function sustainedOver<T extends { readonly at: number; readonly carried?: string }>(samples: readonly T[], now: number, windowMin: number, maxGapMin: number, over: (s: T) => boolean): boolean {
  const start = now - windowMin * MIN;
  const maxGap = maxGapMin * MIN;
  let anchorIdx = -1;
  for (let i = samples.length - 1; i >= 0; i--) if (samples[i]!.at <= start) { anchorIdx = i; break; }
  if (anchorIdx < 0) return false;
  const next = samples[anchorIdx + 1];
  const anchorBridged = !!next?.carried && next.at >= start;
  if (start - samples[anchorIdx]!.at > maxGap && !anchorBridged) return false;
  const run = samples.slice(anchorIdx);
  return run.length > 0 && run.every((s, i) => over(s) && (i === 0 || s.at - run[i - 1]!.at <= maxGap || !!s.carried));
}

// ── signals (one row per consumer tick) ──────────────────────────────────────────────────────────────────────────────

export interface StageSignal {
  readonly at: number;
  readonly stage: Stage;
  /** Units ready for the stage but waiting for a slot this tick. */
  readonly waiting: number;
  /** The slot count the consumer ran this tick with. */
  readonly cap: number;
  /** Units that went through the stage this tick (landed). */
  readonly done: number;
  /** Refusals this tick by class (the stage's conflict_classes are the ones the down rule counts). */
  readonly refused: Readonly<Record<string, number>>;
  /** Present when this row was carried forward while a long consumer tick held the lock (not silence). */
  readonly carried?: string;
  /** LAND-SIGNAL-REFLEX: present when the reflex allocator measured this row itself from the consumer's input queue while the
   *  consumer tick was idle (not dispatched) — fresh pressure for the cap, never proof the consumer tick is alive (silence). */
  readonly sensed?: string;
  /** Queue ages sampled by the consumer, in minutes. Omitted on legacy rows. */
  readonly waitMinutes?: readonly number[];
}

/** An in-progress consumer tick (e.g. land tick holding tick.lock): its start time lets the allocator judge signal age
 *  from last signal + running tick without mistaking a long tick for silence or hiding a pre-tick silence gap. */
export interface ActiveTick {
  readonly startedAt?: number | null;
}

/** Whether a running consumer tick bridges from `last` to `now` without hiding a pre-tick silence gap (> maxGapMin). */
export function activeTickBridges(tick: ActiveTick | null | undefined, last: { readonly at: number } | undefined, now: number, maxGapMin: number): boolean {
  if (!tick || !last || now < last.at) return false;
  if (typeof tick.startedAt === 'number' && Number.isFinite(tick.startedAt)) {
    return tick.startedAt <= now && tick.startedAt - last.at <= maxGapMin * MIN;
  }
  return true;
}

/** The signal rows of one stage, oldest first (rows that do not parse are skipped). */
export function stageSignals(rows: readonly unknown[], stage: Stage): StageSignal[] {
  const out: StageSignal[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const at = typeof o.at === 'string' ? Date.parse(o.at) : NaN;
    if (o.stage !== stage || !Number.isFinite(at) || typeof o.waiting !== 'number' || typeof o.cap !== 'number') continue;
    const refused: Record<string, number> = {};
    if (o.refused && typeof o.refused === 'object') for (const [k, n] of Object.entries(o.refused as Record<string, unknown>)) if (typeof n === 'number' && n > 0) refused[k] = n;
    const carried = typeof o.carried === 'string' && o.carried.trim() ? o.carried : undefined;
    const sensed = typeof o.sensed === 'string' && o.sensed.trim() ? o.sensed : undefined;
    const waitMinutes: number[] = Array.isArray(o.waitMinutes)
      ? o.waitMinutes.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      : stage === 'land' && typeof o.readyAgeP50Min === 'number' && Number.isFinite(o.readyAgeP50Min) && o.readyAgeP50Min >= 0 ? [o.readyAgeP50Min] : [];
    out.push({ at, stage, ...(waitMinutes.length ? { waitMinutes } : {}), waiting: o.waiting, cap: o.cap, done: typeof o.done === 'number' ? o.done : 0, refused, ...(carried ? { carried } : {}), ...(sensed ? { sensed } : {}) });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The land graph tick → one land signal. waiting = this tick's capacity waits (CAPACITY_WAIT) · done = landed · refused = the refusal
 * rows the tick itself wrote (land-graph ledger rows at or after the tick start: `refused` events and new refuse / wait
 * decisions with a class) — a sticky refusal re-read every tick is not counted again.
 */
/** The land conflict classes (src/land-graph CHURN_REFUSALS) — counted only after a slot was taken.
 *  SLOT-CONFLICT-EXCLUDE-SERIAL: `main-moved-overlap` is an intentional serial wait (SERIAL_WAIT_CLASSES) and is never counted. */
export const CONFLICT_SIGNAL_CLASSES: ReadonlySet<string> = new Set(['stale-base-revert', 'merge-conflict', 'main-moved-overlap']);
/** SLOT-CONFLICT-EXCLUDE-SERIAL: intentional hot-file serialization waits — never counted as land conflicts. */
export const SERIAL_WAIT_CLASSES: ReadonlySet<string> = new Set(['main-moved-overlap']);
/** SLOTS-SMART-MERGE-AWARE (대표 12-01 16:3x «스마트 머지 정책이 있는데 너무 구시대적»): the one land loss class the down rule counts
 *  (graphs/policies/stage-slots.yaml land.conflict_classes) — a post-slot conflict smart-merge could NOT merge by machine: a
 *  refusal no refresh can take (no finisher · cross-repo · no head branch) or a refresh that ended `semantic-conflict`. A
 *  post-slot conflict handed to smart-merge (`autoMerge`) is natural overlap of lands in sequence → `overlap` detail, not a loss. */
export const LAND_LOSS_CLASS = 'unmerged-conflict';
type LandRowLike = { readonly at: string; readonly event: string; readonly action?: string; readonly cls?: string; readonly pr?: number; readonly head?: string;
  readonly autoMerge?: boolean; readonly result?: string; readonly persist?: boolean; readonly synthetic?: boolean };
/** LAND-CAPACITY-AUTOSCALE ① (12-02 07:34Z 실측: ready 124 · 22 «tick budget spent» · the signal said «대기 0»): a ready head that
 *  did not start for want of capacity — a full slot cap, or the tick's own time budget (the tick is capacity too). Both are what the
 *  guardian supplies against; serial waits (same files) and in-flight waits are not. */
const CAPACITY_WAIT = /^slots \d+ full$|^tick budget spent/u;
export const isCapacityWait = (d: { readonly action: string; readonly cls?: string; readonly why: string }): boolean => d.action === 'wait' && !d.cls && CAPACITY_WAIT.test(d.why);
/** LAND-CAPACITY-AUTOSCALE ①: the land graph's landable backlog this tick — ready heads (every gate passes · no sticky refusal)
 *  that neither took a slot nor run as a land job, and how long they have been ready (minutes · the ledger's first ready row). */
export interface LandReadyBacklog { readonly count: number; readonly ageP50Min: number | null; readonly ageMaxMin: number | null }
export function landSignalOf(tick: { readonly landed: readonly number[]; readonly decisions: ReadonlyArray<{ readonly action: string; readonly cls?: string; readonly why: string }>; readonly backlog?: LandReadyBacklog },
  rows: ReadonlyArray<LandRowLike>, cap: number, tickStart: Date, at: Date): Record<string, unknown> {
  const capacity = tick.decisions.filter(isCapacityWait);
  const waiting = capacity.length;
  const deferred = capacity.filter((d) => !/^slots /u.test(d.why)).length;
  const refused: Record<string, number> = {};
  const overlap: Record<string, number> = {};
  // LAND-TICK-CEILING (12-01 실측: cap pinned at floor 1 by «충돌 거절 94% (16/17)» — the 16 were zombie PRs already in conflict
  // with main (stale-base guard before any slot · sticky decisions), not lands colliding): a conflict class counts only for a PR
  // that took a slot this tick (a `landing` row) — the down rule asks «did parallel lands collide», not «is the backlog stale».
  // SLOT-CONFLICT-EXCLUDE-SERIAL: intentional serial waits (`main-moved-overlap`) are excluded from conflict refusals altogether.
  // SLOTS-SMART-MERGE-AWARE: a remaining conflict class counts only when smart-merge cannot take it (no `autoMerge`) — else it is overlap (detail).
  // Other classes keep counting as before (signal detail).
  const fresh = rows.filter((r) => Date.parse(r.at) >= tickStart.getTime());
  const tookSlot = new Set(fresh.filter((r) => r.event === 'landing').map((r) => r.pr));
  for (const r of fresh) {
    if (!r.cls) continue;
    if (SERIAL_WAIT_CLASSES.has(r.cls)) continue;
    if (CONFLICT_SIGNAL_CLASSES.has(r.cls)) {
      if (!(r.event === 'refused' && tookSlot.has(r.pr))) continue;
      if (r.autoMerge) overlap[r.cls] = (overlap[r.cls] ?? 0) + 1;
      else refused[LAND_LOSS_CLASS] = (refused[LAND_LOSS_CLASS] ?? 0) + 1;
      continue;
    }
    if (r.event === 'refused' || (r.event === 'decision' && (r.action === 'refuse' || r.action === 'wait'))) refused[r.cls] = (refused[r.cls] ?? 0) + 1;
  }
  // STAGE-SLOTS-AUTO ③: the PRs this tick holds for a review (security-4 · review-mix) — the review stage's waiting count.
  const reviewWaiting = tick.decisions.filter((d) => d.cls === 'review-required').length;
  return { at: at.toISOString(), stage: 'land', waiting, cap, done: tick.landed.length, refused, ...(Object.keys(overlap).length ? { overlap } : {}), reviewWaiting,
    ...(deferred ? { deferred } : {}),
    ...(tick.backlog ? { ready: tick.backlog.count, readyAgeP50Min: tick.backlog.ageP50Min, readyAgeMaxMin: tick.backlog.ageMaxMin } : {}) };
}

/**
 * SLOTS-SMART-MERGE-AWARE: the smart-merge outcome of land-time overlaps → one follow-up land signal (the finisher pass runs after
 * the tick's land signal went out). `outcomes` = the ledger rows written since that signal · `ledger` = every row (the `landing`
 * check). Counts only outcomes of PR·heads that took a slot: `semantic-conflict` = a loss (LAND_LOSS_CLASS) · `auto-merged` =
 * detail. Re-reported book rows (`persist`) and synthetic rows never count. null = nothing to report (no row is written).
 */
export function landSmartMergeSignalOf(outcomes: ReadonlyArray<LandRowLike>, ledger: ReadonlyArray<LandRowLike>, waiting: number, cap: number, at: Date): Record<string, unknown> | null {
  const landedSlot = new Set(ledger.filter((r) => r.event === 'landing' && !r.synthetic).map((r) => `${r.pr}@${r.head}`));
  let lost = 0; let merged = 0;
  for (const r of outcomes) {
    if (r.event !== 'smart-merge' || r.persist || r.synthetic || !landedSlot.has(`${r.pr}@${r.head}`)) continue;
    if (r.result === 'semantic-conflict') lost++;
    else if (r.result === 'auto-merged') merged++;
  }
  if (!lost && !merged) return null;
  return { at: at.toISOString(), stage: 'land', waiting, cap, done: 0, refused: lost ? { [LAND_LOSS_CLASS]: lost } : {}, smartMerged: merged, outcome: 'smart-merge' };
}

const conflictsOf = (s: StageSignal, classes: readonly string[]): number => classes.reduce((n, c) => n + (s.refused[c] ?? 0), 0);

/** Median of the waiting counts over the window · null = no signal in it (KPI «착지 슬롯 대기 p50»). */
export function waitP50(signals: readonly StageSignal[], now: number, windowMin: number): number | null {
  return median(signals.filter((s) => s.at > now - windowMin * MIN && s.at <= now).map((s) => s.waiting));
}

function median(xs: number[]): number | null {
  xs.sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid]! : round2((xs[mid - 1]! + xs[mid]!) / 2);
}

/** Queue-age observations are independent of the legacy queue-depth KPI. */
function waitP50Min(signals: readonly StageSignal[], now: number, windowMin: number): number | null {
  return median(signals.filter(s => !s.carried && !s.sensed && s.at > now - windowMin * MIN && s.at <= now)
    .flatMap(s => s.waitMinutes ?? []));
}

/** REVIEW-WAIT-COUNT-MISMATCH ②: the review row's `waitMinutes` are the CURRENT queue's ages (one snapshot per allocator tick) —
 *  the p50 is the newest fresh row's median, never a median over an hour of snapshots (12-10 08:1x: the queue went 14 → 0 and the
 *  KPI still said p50 2269 min from the older rows). An empty queue = null (no wait). */
export function reviewWaitP50Min(signals: readonly StageSignal[], now: number, windowMin: number): number | null {
  const last = signals.filter(s => !s.carried && s.at > now - windowMin * MIN && s.at <= now).at(-1);
  return last ? median([...(last.waitMinutes ?? [])]) : null;
}

export function queueAgeMinutes(now: number, queuedAt: string): number[] {
  const at = Date.parse(queuedAt);
  return Number.isFinite(at) && at <= now ? [(now - at) / MIN] : [];
}

// ── the remote lane ──────────────────────────────────────────────────────────────────────────────────────────────────

/** One registry host of the lane's route purpose with its RES host-slot ledger numbers. */
export interface LaneHost {
  readonly host: string;
  /** Routable for the purpose now (kit/resource-facts eligibility) · false = the why says why not. */
  readonly ok: boolean;
  readonly why: string;
  /** RES slot-capacity-policy for the host · null = no row (slots_per_host alone bounds it). */
  readonly capacity: number | null;
  /** Active host-slot leases. */
  readonly active: number;
  /** The guardian's last 1-min load and core count for the host (world registry host facts) · absent / null = unmeasured. */
  readonly load1?: number | null;
  readonly ncpu?: number | null;
}
export interface LanePlan {
  /** Open hosts, the least busy first, with the land slots each gives. */
  readonly open: ReadonlyArray<{ host: string; room: number }>;
  /** Total land slots the open hosts give. */
  readonly room: number;
  /** Total land slots every routable host could give (the cap's hard bound). */
  readonly roomAll: number;
  readonly closed: ReadonlyArray<{ host: string; why: string }>;
  /** Hosts open in the previous plan that dropped out now (closed at once · one incident each). */
  readonly dropped: ReadonlyArray<{ host: string; why: string }>;
}

/** The host's measured room: ⌊ncpu × headroom − load1⌋ (its free cores under the guardian's scale_headroom · overload alone
 *  shrinks it) · load unmeasured → LAND-LANE-ROOM-BY-CAPACITY: a known core count gives ⌊ncpu × unmeasured share⌋ (a
 *  conservative share of its capacity · at least 1) · nothing known → 1 (not-policy: one check at a time proves an unmeasured
 *  host — never 0, which would close a live host on a missing probe). */
export const measuredRoom = (h: LaneHost, headroom: number | null, unmeasuredShare: number | null = null, capacity: { overloadLine: number } | null = null): number => {
  const cores = typeof h.ncpu === 'number' && h.ncpu > 0 ? h.ncpu : null;
  // LAND-SLOTS-CAPACITY-ROOM: the capacity basis — the host's share of its cores while it is not overloaded (its own checks'
  // load is the slots in use, not lost room) · over the guardian's overload line → 0 (route away · the inspector).
  if (capacity && headroom !== null && typeof h.load1 === 'number' && cores !== null) return h.load1 / cores > capacity.overloadLine ? 0 : Math.max(0, Math.floor(cores * headroom));
  if (headroom !== null && typeof h.load1 === 'number' && cores !== null) return Math.max(0, Math.floor(cores * headroom - h.load1));
  return cores !== null && unmeasuredShare !== null ? Math.max(1, Math.floor(cores * unmeasuredShare)) : 1;
};

/** The land slots one host gives: min(slots_per_host — or the measured room when the policy has none —, free host-slot leases). */
type LaneRoomPolicy = Pick<RemoteLanePolicy, 'slotsPerHost'> & Partial<Pick<RemoteLanePolicy, 'headroom' | 'unmeasuredCpuShare' | 'unmeasuredSlotsPerHost' | 'roomBasis' | 'overloadLine'>>;
export const hostRoom = (h: LaneHost, p: LaneRoomPolicy): number => {
  if (!h.ok) return 0;
  const capacity = p.roomBasis === 'capacity' && typeof p.overloadLine === 'number' ? { overloadLine: p.overloadLine } : null;
  const measured = measuredRoom(h, p.headroom ?? null, p.unmeasuredCpuShare ?? null, capacity);
  const unmeasured = p.headroom == null || typeof h.ncpu !== 'number' || !Number.isFinite(h.ncpu) || h.ncpu <= 0
    || typeof h.load1 !== 'number' || !Number.isFinite(h.load1);
  const per = p.slotsPerHost ?? (unmeasured ? p.unmeasuredSlotsPerHost ?? measured : measured);
  const overloadBound = capacity && typeof h.load1 === 'number' && typeof h.ncpu === 'number' && h.ncpu > 0 && h.load1 / h.ncpu > capacity.overloadLine ? 0 : per;
  return Math.max(0, Math.min(per, overloadBound, h.capacity === null ? per : h.capacity - h.active));
};

/** Open the least busy hosts until their room covers `need` (at least min_open_hosts) · close the rest. Input order = registry priority (ties). */
export function planRemoteLane(input: { hosts: readonly LaneHost[]; need: number; prevOpen: readonly string[]; policy: LaneRoomPolicy & Pick<RemoteLanePolicy, 'minOpenHosts'> }): LanePlan {
  const rooms = input.hosts.map((h, i) => ({ h, i, room: hostRoom(h, input.policy) }));
  const usable = rooms.filter((r) => r.room > 0).sort((a, b) => b.room - a.room || a.i - b.i);
  const open: Array<{ host: string; room: number }> = [];
  let room = 0;
  for (const r of usable) {
    if (room >= input.need && open.length >= input.policy.minOpenHosts) break;
    open.push({ host: r.h.host, room: r.room }); room += r.room;
  }
  const openSet = new Set(open.map((o) => o.host));
  const closed = rooms.filter((r) => !openSet.has(r.h.host)).map((r) => ({ host: r.h.host,
    why: !r.h.ok ? r.h.why : r.room === 0 ? roomWhy(r.h) : 'not needed for the slot count' }));
  const known = new Map(rooms.map((r) => [r.h.host, r] as const));
  const dropped = input.prevOpen.filter((h) => !openSet.has(h)).flatMap((h) => {
    const r = known.get(h);
    if (!r) return [{ host: h, why: 'gone from the world registry' }];
    if (!r.h.ok) return [{ host: h, why: r.h.why }];
    if (r.room === 0) return [{ host: h, why: roomWhy(r.h) }];
    return []; // closed because it is not needed — not a fault
  });
  return { open, room, roomAll: usable.reduce((n, r) => n + r.room, 0), closed, dropped };
}

/** Why a routable host gives no room: its leases are full, or its measured load is over the headroom (overload = a loss signal). */
const roomWhy = (h: LaneHost): string => h.capacity !== null && h.capacity - h.active <= 0 ? `host-slot leases full (${h.active}/${h.capacity})`
  : typeof h.load1 === 'number' && typeof h.ncpu === 'number' ? `host load ${h.load1}/${h.ncpu} over the headroom` : `host-slot leases full (${h.active}/${h.capacity})`;

/** Which open host checks the n-th land of a tick: each pick takes the host with the most room left (ties: lane order). */
export function ratchetOrder(open: LanePlan['open'], n: number): string[] {
  const left = open.map((o) => ({ host: o.host, left: o.room }));
  const out: string[] = [];
  for (let k = 0; k < n && left.length; k++) {
    const best = left.reduce((a, b) => (b.left > a.left ? b : a));
    out.push(best.host); best.left--;
  }
  return out;
}

// ── the cap plan ─────────────────────────────────────────────────────────────────────────────────────────────────────

// REVIEW-LOOP-HOL-ROUND-CAP: `reviewer-slots` = the review stage's room bound — reviewer halves × per-reviewer slots (the FAST
// window's setting) — never hosts: labelled `host-room` it read as a host shortage (spot VMs for a reviewer-setting bound).
export type StageCapBlock = 'no-signal' | 'cooldown' | 'ceiling' | 'floor' | 'host-room' | 'reviewer-slots' | 'gh-budget';
export interface StageCapPlan {
  readonly stage: Stage;
  readonly cap: number;
  /** Slot demand before applying the lane-room bound. */
  readonly requestedCap?: number;
  readonly queueDepth?: number;
  readonly signalAgeMin?: number;
  /** KNOB-FREEZE-TTL: units through the stage in the conflict window (the knob ledger's throughput read). */
  readonly doneInWindow?: number;
  readonly prev: number;
  readonly delta: number;
  /** Why the pressure rule wanted a change it could not make (or why no rule could judge). */
  readonly blocked?: StageCapBlock;
  /** The pressure numbers the rule read. */
  readonly waitPerSlot: number | null;
  readonly conflictRate: number | null;
  readonly attempts: number;
  readonly why: string;
}

/**
 * GUARDIAN-DEMAND-AWARE (대표 12-18 14:0x «수호자 의식이 너무 좁은 맥락» · OP): the demand the stage's own signal rows cannot see — read from
 * the ledgers every tick (never mail): the gate desk's cap-bound row (<stateRoot>/gate-desk/last-scale.json · «raise the stage-slots cap,
 * not hosts» · its needSlots) ⊕ TC's stage table (<stateRoot>/stage-capacity/latest.json · a red row = below its target with its queue
 * piled). `need` = slots wanted above the cap in force · `source` names the row · `ageMin` its age (a stale row is never demand).
 */
export interface StageDemand { readonly need: number; readonly source: string; readonly ageMin: number }

/** Desk lane → allocator stage (the gate desk's lanes the stage-slots caps bound). */
const DESK_LANE_STAGE: Readonly<Record<string, Stage>> = { pregate: 'test' };

/**
 * GUARDIAN-DEMAND-AWARE — pure: the ledger rows → demand per stage. Desk: a lane row (no jobKind) with `capBound: true` and
 * `needSlots > 0` → need = ⌈needSlots⌉. TC table (schema stage-capacity-desired@1): a row whose doctorStage is an allocator stage with
 * `red: true` (below target ∧ queue piled) → need = ⌈(queue − queueNeed) ÷ wait_per_slot_up⌉ (at least 1). A row older than the
 * stage's signal_max_age_min is not demand (it can never pin a raise). Both → the larger need (sources joined).
 */
export function stageDemandOf(o: { now: number; policy: StageSlotsPolicy; deskScale: unknown; stageTable: unknown }): Partial<Record<Stage, StageDemand>> {
  const out: Partial<Record<Stage, StageDemand>> = {};
  const put = (stage: Stage, d: StageDemand) => {
    const cur = out[stage];
    out[stage] = !cur ? d : { need: Math.max(cur.need, d.need), source: `${cur.source} ⊕ ${d.source}`, ageMin: Math.max(cur.ageMin, d.ageMin) };
  };
  const fresh = (stage: Stage, atRaw: unknown): number | null => {
    const p = o.policy.stages[stage];
    const at = typeof atRaw === 'string' ? Date.parse(atRaw) : NaN;
    if (!p || !Number.isFinite(at) || at > o.now + MIN) return null;
    const age = (o.now - at) / MIN;
    return age <= p.signalMaxAgeMin ? Math.max(0, Math.round(age * 10) / 10) : null;
  };
  const desk = o.deskScale as { at?: unknown; lanes?: unknown } | null;
  if (desk && Array.isArray(desk.lanes)) {
    for (const l of desk.lanes as Array<Record<string, unknown>>) {
      const stage = typeof l?.lane === 'string' ? DESK_LANE_STAGE[l.lane] : undefined;
      if (!stage || l.jobKind !== undefined || l.capBound !== true || typeof l.needSlots !== 'number' || !(l.needSlots > 0)) continue;
      const age = fresh(stage, desk.at);
      if (age === null) continue;
      put(stage, { need: Math.ceil(l.needSlots), source: `GATE-DESK cap-bound(줄 ${String(l.queued ?? '?')} · room ${String(l.room ?? '?')})`, ageMin: age });
    }
  }
  const t = o.stageTable as { schema?: unknown; at?: unknown; stages?: unknown } | null;
  if (t && t.schema === 'stage-capacity-desired@1' && Array.isArray(t.stages)) {
    for (const r of t.stages as Array<Record<string, unknown>>) {
      const stage = (STAGES as readonly string[]).includes(String(r?.doctorStage)) ? r.doctorStage as Stage : null;
      if (!stage || r.red !== true || typeof r.queue !== 'number') continue;
      const p = o.policy.stages[stage]; const age = fresh(stage, t.at);
      if (!p || age === null) continue;
      const over = r.queue - (typeof r.queueNeed === 'number' ? r.queueNeed : 0);
      put(stage, { need: Math.max(1, Math.ceil(over / Math.max(1, p.waitPerSlotUp))), source: `TC 단계 표 ${String(r.id)} 빨강(줄 ${r.queue})`, ageMin: age });
    }
  }
  return out;
}

/** The hourly target link (graphs/policies/throughput-targets.yaml ⊕ the pulse's measured number) · null = unmeasured (never acts). */
export interface ThroughputGap { readonly measured: number; readonly target: number }

/** Behind = measured below target × gap_ratio (a large gap · «?» never counts). */
export const isBehind = (t: ThroughputGap | null, gapRatio: number): boolean => !!t && t.target > 0 && t.measured < t.target * gapRatio;

export function planStageCap(input: {
  now: number; stage: Stage; policy: StageCapPolicy; signals: readonly StageSignal[];
  /** The cap in force (the previous snapshot) · null = none yet → policy.start. */
  current: number | null; lastChangeAt: number | null;
  /** The last cap a fresh signal judged (not a no-signal hold) · null = none yet. */
  lastGood?: number | null;
  /** The stage's room (land: the remote lane's total over every routable host · review: unblocked reviewer halves × per_reviewer_slots). */
  laneRoom: number;
  /** Share of the consumer's hourly GitHub budget left (0–1) · null = unknown (never blocks). */
  ghShareLeft: number | null;
  /** Hourly output vs target (the «목표 수만 정하면» link) · null/absent = unmeasured. */
  throughput?: ThroughputGap | null;
  /** ALLOC-SIGNAL-GAP-CARRY: running consumer tick (e.g. land tick holding tick.lock) — signal age & sustained gap
   *  are judged from last signal + running tick so a long tick (> signal_max_age_min) never breaks «대기 누적». */
  activeTick?: ActiveTick | null;
  /** THROUGHPUT-FAST-MODE: an open FAST window (kit/stage-slots/fast.ts) · null/absent = the normal rules. */
  fast?: FastWindow | null;
  /** REVIEW-LOOP-HOL-ROUND-CAP: how the room was made (review: «2 리뷰어 × 10 (FAST)») — named in the bound's why · absent = none. */
  roomWhy?: string;
  /** GUARDIAN-DEMAND-AWARE: fresh demand from the ledgers (desk cap-bound · TC stage table) · null/absent = the signal rows alone. */
  demand?: StageDemand | null;
}): StageCapPlan {
  const p = input.policy; const now = input.now;
  const prev = input.current ?? p.start;
  const clamp = (n: number) => Math.max(p.floor, Math.min(p.ceiling, n));
  const latest = input.signals.at(-1);
  const bridged = activeTickBridges(input.activeTick, latest, now, p.signalMaxAgeMin);
  const effectiveSignals: readonly StageSignal[] =
    bridged && latest && now > latest.at
      ? [...input.signals, { at: now, stage: latest.stage, waiting: latest.waiting, cap: latest.cap, done: 0, refused: {}, carried: 'tick in progress' }]
      : input.signals;
  const effLatest = effectiveSignals.at(-1);
  const fresh = effLatest && now - effLatest.at <= p.signalMaxAgeMin * MIN ? effLatest : null;
  const win = input.signals.filter((s) => s.at > now - p.conflictWindowMin * MIN && s.at <= now);
  const conflicts = win.reduce((n, s) => n + conflictsOf(s, p.conflictClasses), 0);
  const attempts = win.reduce((n, s) => n + s.done, 0) + conflicts;
  const conflictRate = attempts ? round2(conflicts / attempts) : null;
  // STAGE-SLOTS-TEST-CAP-FLOOR (12-09 08:32Z: «대기 3 ÷ 슬롯 10» with the cap in force 1): a consumer that read a stale snapshot
  // writes its own fallback room as `cap` (10–26) — the slots that actually bound the queue are at most the cap in force.
  const slotsOf = (s: StageSignal): number => Math.max(1, Math.min(s.cap, prev));
  const waitPerSlot = fresh ? round2(fresh.waiting / slotsOf(fresh)) : null;
  const base = { stage: input.stage, prev, waitPerSlot, conflictRate, attempts, doneInWindow: attempts - conflicts, ...(latest ? { queueDepth: latest.waiting, signalAgeMin: Math.max(0, (now - latest.at) / MIN) } : {}) };
  // The lane bound applies whatever the rule says: never more slots than the remote hosts can check (msb1 full → fewer).
  const roomLabel: Record<Stage, string> = {
    land: '원격 착지 레인',
    test: '원격 테스트(pregate) 레인',
    impl: '손 풀 호스트 레인',
    review: '리뷰 계정',
    release: '발행 슬롯 상한',
    author: 'author concurrency limit',
  };
  // REVIEW-LOOP-HOL-ROUND-CAP: the room's real binding constraint — the review stage's room is the reviewer setting, not hosts.
  const roomBlock: StageCapBlock = input.stage === 'review' ? 'reviewer-slots' : 'host-room';
  const roomTxt = input.roomWhy ? ` = ${input.roomWhy}` : '';
  const bound = (want: number, why: string, blocked?: StageCapBlock): StageCapPlan => {
    const c = clamp(want);
    if (c > input.laneRoom) {
      const cap = Math.max(0, Math.min(c, input.laneRoom));
      return { ...base, cap, requestedCap: c, delta: cap - prev, blocked: roomBlock, why: `${why} — ${roomLabel[input.stage]} 여유 ${input.laneRoom}${roomTxt} 슬롯에서 멈춤` };
    }
    return { ...base, cap: c, delta: c - prev, ...(blocked ? { blocked } : {}), why };
  };
  const tp = input.throughput ?? null;
  const behind = isBehind(tp, p.behind.gapRatio);
  const tpTxt = tp ? ` · 시간당 ${tp.measured}/${tp.target}${behind ? ' (목표 미달 큼)' : ''}` : '';
  const head = `대기 ${fresh ? `${fresh.waiting} ÷ 슬롯 ${slotsOf(fresh)} = ${waitPerSlot}` : '?'} (목표 ≤ ${behind ? p.behind.waitPerSlotUp : p.waitPerSlotUp}) · 충돌 거절 ${conflictRate === null ? '?' : `${Math.round(conflictRate * 100)}%`} (${conflicts}/${attempts} · 목표 ≤ ${Math.round(p.conflictRateDown * 100)}%)${tpTxt}`;
  // No fresh signal: nothing can judge the pressure — never pin the floor (11-30 17:43: land cap 1 «no-signal» for 43 min with 6
  // ready). Hold the last judged cap, never under start: start is the policy's neutral count when the pressure is unknown.
  if (!fresh) {
    const hold = Math.max(input.lastGood ?? prev, p.start);
    return bound(hold, `${head} — 신호 없음(${latest ? `${Math.round((now - latest.at) / MIN)}분 전` : '없음'} > ${p.signalMaxAgeMin}분) · ${hold === prev ? '그대로' : `마지막 정상값/시작값 ${hold}`}`, 'no-signal');
  }
  const cooling = input.lastChangeAt !== null && now - input.lastChangeAt < p.cooldownMin * MIN;
  const fast = input.fast ?? null;
  const fastTxt = fast ? ` · FAST ~${new Date(fast.until).toISOString().slice(11, 16)}Z(${fast.by})` : '';
  // Down first: conflicts mean too many lands at once on the same files.
  if (conflictRate !== null && attempts >= p.conflictMinAttempts && conflictRate > p.conflictRateDown) {
    // THROUGHPUT-FAST-MODE: the window holds the cap — only a real loss surge (over loss_rate_abort) still shrinks it.
    if (fast && conflictRate <= fast.lossRateAbort) return bound(prev, `${head}${fastTxt} — 축소 정지(손실 ${Math.round(conflictRate * 100)}% ≤ 급증 ${Math.round(fast.lossRateAbort * 100)}%)`);
    // SLOTS-SMART-MERGE-AWARE: far behind the hourly target with a queue → hold (a shrink only lowers the output further).
    if (behind && p.behind.holdDown && fresh.waiting > 0) return bound(prev, `${head} — 목표 미달 큼 · 대기 ${fresh.waiting} → 축소 보류(손실은 작성자 사건으로)`);
    if (cooling) return bound(prev, `${head} — 줄이려 했으나 직전 변경 ${Math.round((now - input.lastChangeAt!) / MIN)}분 전(${p.cooldownMin}분에 한 걸음)`, 'cooldown');
    if (prev <= p.floor) return bound(prev, `${head} — 하한 ${p.floor}`, 'floor');
    // stepDown null = in proportion to the loss: cap × (1 − conflict rate) at once (40 % conflicts at 10 → 6).
    const down = p.stepDown ?? Math.max(1, prev - Math.floor(prev * (1 - conflictRate)));
    return bound(prev - down, `${head} → 슬롯 −${Math.min(down, prev - p.floor)}${p.stepDown === null ? ' (충돌률 비례)' : ''}`);
  }
  // GUARDIAN-DEMAND-AWARE: a fresh demand row (the desk says the CAP binds while hosts have room · TC's table says the stage is red)
  // raises at once by its need — no sustain window (the row is already a judged demand) · a real loss (above) still wins · cooldown ·
  // the GitHub budget · the ceiling · the lane room still bound it. 12-18: the desk wrote «cap-bound (cap room 5 ≤ host room 22) ·
  // raise the stage-slots cap» for an hour and nobody read it.
  const dem = input.demand && input.demand.need > 0 ? input.demand : null;
  if (dem) {
    const dTxt = `수요 ${dem.source} +${dem.need}(${Math.round(dem.ageMin)}분 전)`;
    if (cooling) return bound(prev, `${head} — ${dTxt} · 직전 변경 ${Math.round((now - input.lastChangeAt!) / MIN)}분 전(${p.cooldownMin}분에 한 걸음)`, 'cooldown');
    if (input.ghShareLeft !== null && input.ghShareLeft < p.ghMinShareLeft) return bound(prev, `${head} — ${dTxt} · GitHub 예산 남은 몫 ${Math.round(input.ghShareLeft * 100)}% < ${Math.round(p.ghMinShareLeft * 100)}%`, 'gh-budget');
    if (prev >= p.ceiling) return bound(prev, `${head} — ${dTxt} · 상한 ${p.ceiling}`, 'ceiling');
    if (prev >= input.laneRoom) return { ...bound(prev, `${head} — ${dTxt} · ${roomLabel[input.stage]} 여유 ${input.laneRoom}${roomTxt}`, roomBlock), requestedCap: clamp(prev + dem.need) };
    return bound(prev + dem.need, `${head} — ${dTxt} → 슬롯 +${Math.min(dem.need, p.ceiling - prev, Math.max(0, input.laneRoom - prev))} (수요 원장)`);
  }
  // Behind the hourly target with units still waiting at a full cap = the slots bind: a lower bar and a step sized by the queue
  // (the slots the queue needs at wait_per_slot_up each), never smaller than step_up.
  const upAt = behind ? p.behind.waitPerSlotUp : p.waitPerSlotUp;
  // THROUGHPUT-FAST-MODE: a queue over the cap jumps at once to the queue (one land per slot) — no sustain, no cooldown; the
  // lane room (FAST headroom), the ceiling and the GitHub budget still bound it.
  if (fast && fresh.waiting > prev) {
    if (input.ghShareLeft !== null && input.ghShareLeft < p.ghMinShareLeft) return bound(prev, `${head}${fastTxt} — GitHub 예산 남은 몫 ${Math.round(input.ghShareLeft * 100)}% < ${Math.round(p.ghMinShareLeft * 100)}%`, 'gh-budget');
    if (prev >= p.ceiling) return bound(prev, `${head}${fastTxt} — 상한 ${p.ceiling}`, 'ceiling');
    if (prev >= input.laneRoom) return bound(prev, `${head}${fastTxt} — ${roomLabel[input.stage]} 여유 ${input.laneRoom}${roomTxt}`, roomBlock);
    return bound(fresh.waiting, `${head}${fastTxt} → 슬롯 +${Math.min(fresh.waiting, p.ceiling, input.laneRoom) - prev} (FAST · 대기 전부)`);
  }
  // STAGE-SLOTS-TEST-CAP-FLOOR: far behind the target with a queue the whole window → up regardless of the per-slot rate (12-09: test
  // cap 1 held «그대로» at 4/50 lands/h with 3–6 pregates waiting · the lane closed msb1/minim5 as «not needed for the slot count»).
  const queueUp = behind && p.behind.stepUpOnQueue === true;
  if (sustainedOver(effectiveSignals, now, p.sustainMin, p.signalMaxAgeMin, (s) => (queueUp && s.waiting > 0) || s.waiting / slotsOf(s) > upAt)) {
    if (cooling) return bound(prev, `${head} ${p.sustainMin}분 지속 — 직전 변경 ${Math.round((now - input.lastChangeAt!) / MIN)}분 전(${p.cooldownMin}분에 한 걸음)`, 'cooldown');
    if (input.ghShareLeft !== null && input.ghShareLeft < p.ghMinShareLeft) return bound(prev, `${head} ${p.sustainMin}분 지속 — GitHub 예산 남은 몫 ${Math.round(input.ghShareLeft * 100)}% < ${Math.round(p.ghMinShareLeft * 100)}%`, 'gh-budget');
    if (prev >= p.ceiling) return bound(prev, `${head} ${p.sustainMin}분 지속 — 상한 ${p.ceiling}`, 'ceiling');
    // stepUp null = one jump to the slots the queue needs at the target rate (⌈waiting ÷ up bar⌉ · at least +1).
    const step = p.stepUp === null ? Math.max(1, Math.ceil(fresh.waiting / Math.max(1, upAt)) - prev)
      : behind ? Math.max(p.stepUp, Math.ceil(fresh.waiting / Math.max(1, p.waitPerSlotUp)) - prev) : p.stepUp;
    if (prev >= input.laneRoom) return { ...bound(prev, `${head} ${p.sustainMin}분 지속 — ${roomLabel[input.stage]} 여유 ${input.laneRoom}${roomTxt}`, roomBlock), requestedCap: clamp(prev + step) };
    const shown = Math.min(step, p.ceiling - prev, Math.max(0, input.laneRoom - prev));
    return bound(prev + step, `${head} ${p.sustainMin}분 지속 → 슬롯 +${shown}${p.stepUp === null ? ' (대기 비례)' : ''}${behind ? ' (목표 연동)' : ''}`);
  }
  return bound(prev, `${head} — 그대로`);
}

// ── one tick, pure (the live node and the sims run this same fold) ─────────────────────────────────────────────────────

/** Signal silence of one stage: minutes since its last row · incident = at or over silence.incident_after_min. */
export interface StageSilence { readonly min: number | null; readonly incident: boolean; readonly owner: string; readonly severity: string }
const silenceOf = (signals: readonly StageSignal[], now: number, p: StageCapPolicy, activeTick?: ActiveTick | null): StageSilence => {
  // LAND-SIGNAL-REFLEX: a row the allocator sensed itself keeps the cap fresh but never says the consumer tick spoke.
  const last = signals.filter(s => !s.sensed).at(-1);
  if (activeTickBridges(activeTick, last, now, p.signalMaxAgeMin)) {
    return { min: 0, incident: false, owner: p.silence.owner, severity: p.silence.severity };
  }
  const min = last ? Math.round((now - last.at) / MIN) : null;
  return { min, incident: min === null || min >= p.silence.incidentAfterMin, owner: p.silence.owner, severity: p.silence.severity };
};

export interface StageWaitDuration {
  /** Median sampled queue age in minutes, or null when there are no observations. */
  readonly waitP50Min: number | null;
}

export interface StageSlotsSnapshotLand extends StageWaitDuration {
  /** GUARDIAN-SLOT-STALE-GH-BUDGET: since when the same bound holds (ISO) · its age in minutes · null = not bound. */
  readonly blockedSince?: string | null; readonly blockedMin?: number | null;
  readonly requestedCap?: number;
  readonly queueDepth?: number;
  readonly signalAgeMin?: number;
  /** KNOB-FREEZE-TTL: units through the stage in the conflict window (the knob ledger's throughput read). */
  readonly doneInWindow?: number;
  readonly wired?: true;
  readonly cap: number; readonly prev: number; readonly delta: number; readonly blocked: StageCapBlock | null; readonly why: string;
  readonly changedAt: string | null;
  /** The last cap a fresh signal judged (the no-signal hold keeps it · never the floor by default). */
  readonly lastGoodCap: number | null;
  readonly silence: StageSilence;
  readonly kpi: { readonly waitP50: number | null; readonly waitPerSlot: number | null; readonly conflictRate: number | null };
  readonly lane: { readonly open: LanePlan['open']; readonly room: number; readonly roomAll: number; readonly closed: LanePlan['closed']; readonly dropped: LanePlan['dropped'] };
  /** The lane host for the n-th land of the next tick (cap entries). */
  readonly ratchetHosts: readonly string[];
}
export interface StageSlotsSnapshotReview extends StageWaitDuration {
  /** GUARDIAN-SLOT-STALE-GH-BUDGET: since when the same bound holds (ISO) · its age in minutes · null = not bound. */
  readonly blockedSince?: string | null; readonly blockedMin?: number | null;
  readonly wired?: true;
  readonly cap: number; readonly prev: number; readonly delta: number; readonly blocked: StageCapBlock | null; readonly why: string;
  readonly changedAt: string | null; readonly lastGoodCap: number | null; readonly silence: StageSilence;
  readonly kpi: { readonly waitP50: number | null; readonly waitPerSlot: number | null; readonly overloadRate: number | null };
  /** Unblocked reviewer halves (review-mix) × per_reviewer_slots — the account bound. */
  readonly room: number; readonly reviewers: readonly string[];
}
export interface StageSlotsSnapshotStage extends StageWaitDuration {
  /** GUARDIAN-SLOT-STALE-GH-BUDGET: since when the same bound holds (ISO) · its age in minutes · null = not bound. */
  readonly blockedSince?: string | null; readonly blockedMin?: number | null;
  readonly requestedCap?: number;
  readonly queueDepth?: number;
  readonly signalAgeMin?: number;
  /** KNOB-FREEZE-TTL: units through the stage in the conflict window (the knob ledger's throughput read). */
  readonly doneInWindow?: number;
  readonly wired?: true;
  readonly cap: number; readonly prev: number; readonly delta: number; readonly blocked: StageCapBlock | null; readonly why: string;
  readonly changedAt: string | null; readonly lastGoodCap: number | null; readonly silence: StageSilence;
  readonly kpi: { readonly waitP50: number | null; readonly waitPerSlot: number | null; readonly conflictRate: number | null };
  readonly room: number;
  readonly lane?: { readonly open: LanePlan['open']; readonly room: number; readonly roomAll: number; readonly closed: LanePlan['closed']; readonly dropped: LanePlan['dropped'] };
  readonly hostOrder?: readonly string[];
}
export interface StageSlotsSnapshot {
  readonly at: string;
  /** THROUGHPUT-FAST-MODE: the open FAST window (who · until) · null = normal rules. */
  readonly fast?: { readonly until: string; readonly by: string } | null;
  readonly stages: Readonly<Record<Stage, StageSlotsSnapshotLand | StageSlotsSnapshotReview | StageSlotsSnapshotStage | (StageWaitDuration & { readonly wired: false })>>;
  readonly line: string;
}

/** The previous snapshot's stage (cap · changedAt · last good cap · open lane hosts) · nulls when absent or unreadable. */
export function previousStage(prev: unknown, stage: Stage): { cap: number | null; changedAt: number | null; lastGood: number | null; open: string[] } {
  const st = (prev as { stages?: Record<string, Partial<StageSlotsSnapshotLand>> } | null)?.stages?.[stage];
  const cap = typeof st?.cap === 'number' && Number.isFinite(st.cap) ? st.cap : null;
  const changedAt = typeof st?.changedAt === 'string' && Number.isFinite(Date.parse(st.changedAt)) ? Date.parse(st.changedAt) : null;
  // A snapshot from before lastGoodCap: its cap counts as good unless it was itself a no-signal hold.
  const lastGood = typeof st?.lastGoodCap === 'number' && Number.isFinite(st.lastGoodCap) ? st.lastGoodCap : st?.blocked !== 'no-signal' ? cap : null;
  const open = Array.isArray(st?.lane?.open) ? st!.lane!.open.map((o) => o?.host).filter((h): h is string => typeof h === 'string') : [];
  return { cap, changedAt, lastGood, open };
}
export const previousLand = (prev: unknown) => previousStage(prev, 'land');

/** GUARDIAN-SLOT-STALE-GH-BUDGET: since when the stage has been held by the same bound · null = not bound now. Carried from the previous
 *  snapshot while the reason is the same; a new reason (or none) restarts it. */
export function blockedSinceOf(prev: unknown, stage: Stage, blocked: StageCapBlock | null, at: string): string | null {
  if (!blocked) return null;
  const st = (prev as { stages?: Record<string, { blocked?: unknown; blockedSince?: unknown }> } | null)?.stages?.[stage];
  return st?.blocked === blocked && typeof st.blockedSince === 'string' && Number.isFinite(Date.parse(st.blockedSince)) ? st.blockedSince : at;
}

/** The review stage's inputs the live side measures (review-mix blocked map · the throughput gap). */
export interface ReviewInput { readonly unblocked: readonly string[] }

export function stageSlotsTick(input: {
  now: number; policy: StageSlotsPolicy; signalRows: readonly unknown[]; prev: unknown; hosts: readonly LaneHost[]; ghShareLeft: number | null;
  /** Measured hourly output per target key (lands_per_hour · greens_per_hour) with its target · absent = unmeasured. */
  throughput?: Readonly<Partial<Record<'lands_per_hour' | 'greens_per_hour', ThroughputGap>>>;
  /** Review stage: the reviewer halves not blocked now (review-mix) · absent = review not measured this tick (cap holds). */
  review?: ReviewInput | null;
  /** ALLOC-SIGNAL-GAP-CARRY: running land tick info (lock held + start time) so signal age is last signal + running tick. */
  landActiveTick?: ActiveTick | null;
  /** Test stage (pregate) lane hosts · absent = reuses `hosts`. */
  testHosts?: readonly LaneHost[];
  /** Impl stage (hand-pool) placement hosts · absent = unbounded by host lane (ceiling applies). */
  implHosts?: readonly LaneHost[];
  /** Release stage available slot room · absent = policy ceiling. */
  releaseRoom?: number;
  /** THROUGHPUT-FAST-MODE: the FAST window when one is open now (fastWindowOf) · null/absent = normal rules. */
  fast?: FastWindow | null;
  /** PIPELINE-RNR-ONE-STREAM: a stage's ceiling in force from its ceiling_knob (COS desired › phase table › policies) · absent = the
   *  policy literal. Never below the stage floor. */
  ceilings?: Partial<Readonly<Record<Stage, number>>>;
  /** GUARDIAN-DEMAND-AWARE: per-stage demand read from the ledgers this tick (liveStageDemand) · absent = none. */
  demand?: Partial<Readonly<Record<Stage, StageDemand | null>>>;
}): {
  snapshot: StageSlotsSnapshot;
  plan: StageCapPlan | null;
  lane: LanePlan | null;
  reviewPlan: StageCapPlan | null;
  testPlan: StageCapPlan | null;
  testLane: LanePlan | null;
  implPlan: StageCapPlan | null;
  implLane: LanePlan | null;
  releasePlan: StageCapPlan | null;
} {
  const stages = {} as Record<Stage, StageSlotsSnapshotLand | StageSlotsSnapshotReview | StageSlotsSnapshotStage | (StageWaitDuration & { wired: false })>;
  for (const s of STAGES) stages[s] = { wired: false, waitP50Min: null };
  const at = new Date(input.now).toISOString();
  const lines: string[] = [];
  let plan: StageCapPlan | null = null; let lane: LanePlan | null = null; let reviewPlan: StageCapPlan | null = null;
  let testPlan: StageCapPlan | null = null; let testLane: LanePlan | null = null;
  let implPlan: StageCapPlan | null = null; let implLane: LanePlan | null = null;
  let releasePlan: StageCapPlan | null = null;

  const fast = input.fast && input.now < input.fast.until ? input.fast : null;
  if (fast) lines.push(`FAST ~${new Date(fast.until).toISOString().slice(11, 16)}Z(${fast.by})`);
  const landPolicy = input.policy.stages.land;
  // FAST: the lane room per host is measured under the FAST headroom (the guardian's overload line) instead of scale_headroom.
  const p = landPolicy && landPolicy.remoteLane && fast ? { ...landPolicy, remoteLane: { ...landPolicy.remoteLane, headroom: Math.max(landPolicy.remoteLane.headroom ?? 0, fast.headroom) } } : landPolicy;
  if (p && p.remoteLane) {
    const signals = stageSignals(input.signalRows, 'land');
    const prev = previousStage(input.prev, 'land');
    const all = planRemoteLane({ hosts: input.hosts, need: Number.MAX_SAFE_INTEGER, prevOpen: [], policy: p.remoteLane });
    // No snapshot yet → the cap the consumer last ran with (its old fixed number · 8 at 20:59), not the policy start: the first
    // tick of the allocator must not halve a hand-raised count before the pressure says so.
    const current = prev.cap ?? signals.at(-1)?.cap ?? null;
    plan = planStageCap({ now: input.now, stage: 'land', policy: p, signals, current, lastChangeAt: prev.changedAt, lastGood: prev.lastGood, laneRoom: all.roomAll,
      ghShareLeft: input.ghShareLeft, throughput: input.throughput?.[p.behind.target] ?? null, activeTick: input.landActiveTick ?? null, fast , demand: input.demand?.land ?? null });
    lane = planRemoteLane({ hosts: input.hosts, need: plan.cap, prevOpen: prev.open, policy: p.remoteLane });
    const changedAt = plan.delta !== 0 ? at : prev.changedAt !== null ? new Date(prev.changedAt).toISOString() : null;
    const kpi = { waitP50: waitP50(signals, input.now, input.policy.kpiWindowMin), waitPerSlot: plan.waitPerSlot, conflictRate: plan.conflictRate };
    const silence = silenceOf(signals, input.now, p, input.landActiveTick);
    stages.land = { ...(plan.queueDepth !== undefined ? { queueDepth: plan.queueDepth, signalAgeMin: plan.signalAgeMin } : {}), ...(typeof plan.doneInWindow === 'number' ? { doneInWindow: plan.doneInWindow } : {}), ...(plan.requestedCap !== undefined ? { requestedCap: plan.requestedCap } : {}), waitP50Min: waitP50Min(signals, input.now, input.policy.kpiWindowMin), cap: plan.cap, prev: plan.prev, delta: plan.delta, blocked: plan.blocked ?? null, why: plan.why, changedAt, lastGoodCap: plan.blocked === 'no-signal' ? prev.lastGood : plan.cap, silence, kpi,
      lane: { open: lane.open, room: lane.room, roomAll: lane.roomAll, closed: lane.closed, dropped: lane.dropped }, ratchetHosts: ratchetOrder(lane.open, plan.cap) };
    lines.push(`착지 슬롯 ${plan.prev}→${plan.cap}${plan.blocked ? ` [${plan.blocked}]` : ''} · 대기 p50 ${kpi.waitP50 ?? '?'} · 원격 레인 ${lane.open.map((o) => `${o.host}:${o.room}`).join(',') || '없음'}${lane.dropped.length ? ` · 닫힘 ${lane.dropped.map((d) => d.host).join(',')}` : ''}${silence.incident ? ` · 신호 끊김 ${silence.min ?? '∞'}분` : ''}`);
  } else lines.push('착지 슬롯 미배선');
  // KNOB-FREEZE-HOST-LOSS (OP 12-14 14:4x «값 리터럴 금지»): the test (pregate) ceiling in force = its ceiling_knob (GATE-DESK
  // scale_slots_max · COS desired › phase table › policies) like review's — the literal ceiling is only the fallback when unreadable.
  // 12-14: 7 spots gave the pregate lane 32 slots of room and the literal 12 was the only bound with no door to move it.
  const tp0 = input.policy.stages.test;
  const tCeil = input.ceilings?.test;
  const tp = tp0 && typeof tCeil === 'number' && Number.isFinite(tCeil) && tCeil >= tp0.floor ? { ...tp0, ceiling: tCeil } : tp0;
  if (tp) {
    const signals = stageSignals(input.signalRows, 'test');
    const prev = previousStage(input.prev, 'test');
    const testHosts = input.testHosts ?? input.hosts;
    const all = tp.remoteLane ? planRemoteLane({ hosts: testHosts, need: Number.MAX_SAFE_INTEGER, prevOpen: [], policy: tp.remoteLane }) : null;
    const room = all ? all.roomAll : tp.ceiling;
    const current = prev.cap ?? signals.at(-1)?.cap ?? null;
    testPlan = planStageCap({ now: input.now, stage: 'test', policy: tp, signals, current, lastChangeAt: prev.changedAt, lastGood: prev.lastGood, laneRoom: room,
      ghShareLeft: input.ghShareLeft, throughput: input.throughput?.[tp.behind.target] ?? null , demand: input.demand?.test ?? null });
    testLane = tp.remoteLane ? planRemoteLane({ hosts: testHosts, need: testPlan.cap, prevOpen: prev.open, policy: tp.remoteLane }) : null;
    const changedAt = testPlan.delta !== 0 ? at : prev.changedAt !== null ? new Date(prev.changedAt).toISOString() : null;
    const kpi = { waitP50: waitP50(signals, input.now, input.policy.kpiWindowMin), waitPerSlot: testPlan.waitPerSlot, conflictRate: testPlan.conflictRate };
    const silence = silenceOf(signals, input.now, tp);
    stages.test = { ...(testPlan.queueDepth !== undefined ? { queueDepth: testPlan.queueDepth, signalAgeMin: testPlan.signalAgeMin } : {}), ...(typeof testPlan.doneInWindow === 'number' ? { doneInWindow: testPlan.doneInWindow } : {}), ...(testPlan.requestedCap !== undefined ? { requestedCap: testPlan.requestedCap } : {}), waitP50Min: waitP50Min(signals, input.now, input.policy.kpiWindowMin),
      cap: testPlan.cap, prev: testPlan.prev, delta: testPlan.delta, blocked: testPlan.blocked ?? null, why: testPlan.why, changedAt,
      lastGoodCap: testPlan.blocked === 'no-signal' ? prev.lastGood : testPlan.cap, silence, kpi, room,
      ...(testLane ? { lane: { open: testLane.open, room: testLane.room, roomAll: testLane.roomAll, closed: testLane.closed, dropped: testLane.dropped }, hostOrder: ratchetOrder(testLane.open, testPlan.cap) } : {}),
    };
    lines.push(`테스트 슬롯 ${testPlan.prev}→${testPlan.cap}${testPlan.blocked ? ` [${testPlan.blocked}]` : ''} · 대기 p50 ${kpi.waitP50 ?? '?'}`);
  }

  const ip = input.policy.stages.impl;
  if (ip) {
    const signals = stageSignals(input.signalRows, 'impl');
    const prev = previousStage(input.prev, 'impl');
    const hasImplHosts = input.implHosts !== undefined;
    const all = ip.remoteLane && hasImplHosts ? planRemoteLane({ hosts: input.implHosts!, need: Number.MAX_SAFE_INTEGER, prevOpen: [], policy: ip.remoteLane }) : null;
    const room = all ? all.roomAll : ip.ceiling;
    const current = prev.cap ?? signals.at(-1)?.cap ?? null;
    implPlan = planStageCap({ now: input.now, stage: 'impl', policy: ip, signals, current, lastChangeAt: prev.changedAt, lastGood: prev.lastGood, laneRoom: room,
      ghShareLeft: null, throughput: input.throughput?.[ip.behind.target] ?? null , demand: input.demand?.impl ?? null });
    implLane = ip.remoteLane && hasImplHosts ? planRemoteLane({ hosts: input.implHosts!, need: implPlan.cap, prevOpen: prev.open, policy: ip.remoteLane }) : null;
    const changedAt = implPlan.delta !== 0 ? at : prev.changedAt !== null ? new Date(prev.changedAt).toISOString() : null;
    const kpi = { waitP50: waitP50(signals, input.now, input.policy.kpiWindowMin), waitPerSlot: implPlan.waitPerSlot, conflictRate: implPlan.conflictRate };
    const silence = silenceOf(signals, input.now, ip);
    stages.impl = { ...(implPlan.queueDepth !== undefined ? { queueDepth: implPlan.queueDepth, signalAgeMin: implPlan.signalAgeMin } : {}), ...(typeof implPlan.doneInWindow === 'number' ? { doneInWindow: implPlan.doneInWindow } : {}), ...(implPlan.requestedCap !== undefined ? { requestedCap: implPlan.requestedCap } : {}), waitP50Min: waitP50Min(signals, input.now, input.policy.kpiWindowMin),
      cap: implPlan.cap, prev: implPlan.prev, delta: implPlan.delta, blocked: implPlan.blocked ?? null, why: implPlan.why, changedAt,
      lastGoodCap: implPlan.blocked === 'no-signal' ? prev.lastGood : implPlan.cap, silence, kpi, room,
      ...(implLane ? { lane: { open: implLane.open, room: implLane.room, roomAll: implLane.roomAll, closed: implLane.closed, dropped: implLane.dropped }, hostOrder: ratchetOrder(implLane.open, implPlan.cap) } : {}),
    };
    lines.push(`구현 슬롯 ${implPlan.prev}→${implPlan.cap}${implPlan.blocked ? ` [${implPlan.blocked}]` : ''} · 대기 p50 ${kpi.waitP50 ?? '?'}`);
  }

  const rBase = input.policy.stages.review;
  const rCeil = input.ceilings?.review;
  const r0 = rBase && typeof rCeil === 'number' && Number.isFinite(rCeil) && rCeil >= rBase.floor ? { ...rBase, ceiling: rCeil } : rBase;
  // FAST: each unblocked reviewer half gives the FAST per-reviewer count · no fixed ceiling (the account room bounds it · overload
  // surges still shrink it).
  const r = r0 && r0.perReviewerSlots !== null && fast ? { ...r0, perReviewerSlots: Math.max(r0.perReviewerSlots, fast.reviewPerReviewerSlots), ceiling: Infinity } : r0;
  if (r && r.perReviewerSlots !== null) {
    const signals = stageSignals(input.signalRows, 'review');
    const prev = previousStage(input.prev, 'review');
    const unblocked = input.review?.unblocked ?? null;
    // Account bound: each unblocked reviewer half gives per_reviewer_slots · unmeasured this tick → the cap in force stands.
    const room = unblocked === null ? (prev.cap ?? r.start) : unblocked.length * r.perReviewerSlots;
    reviewPlan = planStageCap({ now: input.now, stage: 'review', policy: r, signals, current: prev.cap, lastChangeAt: prev.changedAt, lastGood: prev.lastGood, laneRoom: room,
      ghShareLeft: null, throughput: input.throughput?.[r.behind.target] ?? null, fast,
      roomWhy: unblocked === null ? '리뷰어 미측정 · 걸린 상한 유지' : `리뷰어 ${unblocked.length} × 리뷰어당 ${r.perReviewerSlots}${fast ? ' (FAST 설정)' : ''}` });
    const changedAt = reviewPlan.delta !== 0 ? at : prev.changedAt !== null ? new Date(prev.changedAt).toISOString() : null;
    const silence = silenceOf(signals, input.now, r);
    const kpi = { waitP50: waitP50(signals, input.now, input.policy.kpiWindowMin), waitPerSlot: reviewPlan.waitPerSlot, overloadRate: reviewPlan.conflictRate };
    stages.review = { waitP50Min: reviewWaitP50Min(signals, input.now, input.policy.kpiWindowMin), cap: reviewPlan.cap, prev: reviewPlan.prev, delta: reviewPlan.delta, blocked: reviewPlan.blocked ?? null, why: reviewPlan.why, changedAt,
      lastGoodCap: reviewPlan.blocked === 'no-signal' ? prev.lastGood : reviewPlan.cap, silence, kpi, room, reviewers: unblocked ?? [] };
    lines.push(`리뷰 동시 ${reviewPlan.prev}→${reviewPlan.cap}${reviewPlan.blocked ? ` [${reviewPlan.blocked}]` : ''} · 대기 p50 ${kpi.waitP50 ?? '?'} · 계정 여유 ${room}(${(unblocked ?? ['?']).join('+') || '없음'})`);
  }
  const rp = input.policy.stages.release;
  if (rp) {
    const signals = stageSignals(input.signalRows, 'release');
    const prev = previousStage(input.prev, 'release');
    const room = input.releaseRoom ?? rp.ceiling;
    const current = prev.cap ?? signals.at(-1)?.cap ?? null;
    releasePlan = planStageCap({ now: input.now, stage: 'release', policy: rp, signals, current, lastChangeAt: prev.changedAt, lastGood: prev.lastGood, laneRoom: room,
      ghShareLeft: input.ghShareLeft, throughput: input.throughput?.[rp.behind.target] ?? null , demand: input.demand?.release ?? null });
    const changedAt = releasePlan.delta !== 0 ? at : prev.changedAt !== null ? new Date(prev.changedAt).toISOString() : null;
    const kpi = { waitP50: waitP50(signals, input.now, input.policy.kpiWindowMin), waitPerSlot: releasePlan.waitPerSlot, conflictRate: releasePlan.conflictRate };
    const silence = silenceOf(signals, input.now, rp);
    stages.release = { waitP50Min: waitP50Min(signals, input.now, input.policy.kpiWindowMin),
      cap: releasePlan.cap, prev: releasePlan.prev, delta: releasePlan.delta, blocked: releasePlan.blocked ?? null, why: releasePlan.why, changedAt,
      lastGoodCap: releasePlan.blocked === 'no-signal' ? prev.lastGood : releasePlan.cap, silence, kpi, room,
    };
    lines.push(`발행 슬롯 ${releasePlan.prev}→${releasePlan.cap}${releasePlan.blocked ? ` [${releasePlan.blocked}]` : ''} · 대기 p50 ${kpi.waitP50 ?? '?'}`);
  }

  const author = input.policy.stages.author;
  if (author) {
    const signals = stageSignals(input.signalRows, 'author');
    const prev = previousStage(input.prev, 'author');
    const plan = planStageCap({
      now: input.now, stage: 'author', policy: author, signals,
      current: prev.cap ?? signals.at(-1)?.cap ?? null, lastChangeAt: prev.changedAt,
      lastGood: prev.lastGood, laneRoom: author.ceiling, ghShareLeft: null,
    });
    const duration = waitP50Min(signals, input.now, input.policy.kpiWindowMin);
    stages.author = {
      wired: true, cap: plan.cap, prev: plan.prev, delta: plan.delta, blocked: plan.blocked ?? null, why: plan.why,
      changedAt: plan.delta !== 0 ? at : prev.changedAt === null ? null : new Date(prev.changedAt).toISOString(),
      lastGoodCap: plan.blocked === 'no-signal' ? prev.lastGood : plan.cap,
      silence: silenceOf(signals, input.now, author), room: author.ceiling, waitP50Min: duration,
      kpi: { waitP50: waitP50(signals, input.now, input.policy.kpiWindowMin), waitPerSlot: plan.waitPerSlot, conflictRate: plan.conflictRate },
    };
    lines.push(`Author slots ${plan.prev} → ${plan.cap} · queue age p50 ${duration === null ? 'unavailable' : `${duration} min`}`);
  }

  // GUARDIAN-SLOT-STALE-GH-BUDGET: every bound carries its basis and age — the same reason held tick after tick is visible as a number
  // (KPI «근거 나이» · a cap-bound / gh-budget hold that never lifts is a structure fault, not a slot count).
  const ages: string[] = [];
  for (const s of STAGES) {
    const st = stages[s] as { blocked?: StageCapBlock | null; wired?: boolean };
    if (st.wired === false || !('blocked' in st)) continue;
    const since = blockedSinceOf(input.prev, s, st.blocked ?? null, at);
    (stages as Record<string, unknown>)[s] = { ...st, blockedSince: since, blockedMin: since ? Math.round((input.now - Date.parse(since)) / 60_000) : null };
    if (since && st.blocked && input.now - Date.parse(since) >= 60_000) ages.push(`${s}:${st.blocked} ${Math.round((input.now - Date.parse(since)) / 60_000)}분`);
  }
  if (ages.length) lines.push(`근거 나이 ${ages.join(', ')}`);
  return { snapshot: { at, stages, line: lines.join(' · '), fast: fast ? { until: new Date(fast.until).toISOString(), by: fast.by } : null }, plan, lane, reviewPlan, testPlan, testLane, implPlan, implLane, releasePlan };
}

/** Test stage (pregate) signal row. */
export function testSignalOf(m: { waiting: number; cap: number; done: number; waitMinutes?: readonly number[]; refused?: Readonly<Record<string, number>> }, at: Date): Record<string, unknown> {
  return { at: at.toISOString(), stage: 'test', waiting: m.waiting, cap: m.cap, done: m.done, refused: m.refused ?? {}, waitMinutes: m.waitMinutes };
}

/** Impl stage (hand pool) signal row. */
export function implSignalOf(m: { waiting: number; cap: number; done: number; waitMinutes?: readonly number[]; refused?: Readonly<Record<string, number>> }, at: Date): Record<string, unknown> {
  return { at: at.toISOString(), stage: 'impl', waiting: m.waiting, cap: m.cap, done: m.done, refused: m.refused ?? {}, waitMinutes: m.waitMinutes };
}

/** Release stage (release train) signal row. */
export function releaseSignalOf(m: { waiting: number; cap: number; done: number; waitMinutes?: readonly number[]; refused?: Readonly<Record<string, number>> }, at: Date): Record<string, unknown> {
  return { at: at.toISOString(), stage: 'release', waiting: m.waiting, cap: m.cap, done: m.done, refused: m.refused ?? {}, waitMinutes: m.waitMinutes };
}

/** Review stage signal from the allocator's own measure: waiting = PRs held for a review · inflight = occupied review slots ·
 *  done = reviews finished since the last row · refused.overload = reviews that died on a provider overload since the last row. */
export function reviewSignalOf(m: { waiting: number; inflight: number; cap: number; done: number; overload: number; waitMinutes?: readonly number[] }, at: Date): Record<string, unknown> {
  return { at: at.toISOString(), stage: 'review', waiting: m.waiting, inflight: m.inflight, cap: m.cap, done: m.done, waitMinutes: m.waitMinutes, refused: m.overload > 0 ? { overload: m.overload } : {} };
}

/** A carried row: the consumer is busy (its tick holds the lock) and wrote nothing since — the last waiting count stands for
 *  now, so a long tick is not «silence» and the sustained fold keeps its run. null = nothing to carry (no prior row). */
export function carriedSignalOf(rows: readonly unknown[], stage: Stage, at: Date, why: string): Record<string, unknown> | null {
  const last = stageSignals(rows, stage).at(-1);
  if (!last) return null;
  const raw = [...rows].reverse().find((r) => (r as Record<string, unknown>)?.stage === stage) as Record<string, unknown> | undefined;
  return { at: at.toISOString(), stage, waiting: last.waiting, cap: last.cap, done: 0, refused: {}, ...(typeof raw?.reviewWaiting === 'number' ? { reviewWaiting: raw.reviewWaiting } : {}), carried: why };
}

/** A consumer's read of the land stage: the guardian's cap and ratchet order when the snapshot is fresh · null = stale / absent. */
export function landSlotsFrom(snapshot: unknown, now: number, maxAgeMin: number): { cap: number; ratchetHosts: string[]; why: string } | null {
  const s = snapshot as Partial<StageSlotsSnapshot> | null;
  const at = typeof s?.at === 'string' ? Date.parse(s.at) : NaN;
  const land = s?.stages?.land as Partial<StageSlotsSnapshotLand> | undefined;
  if (!Number.isFinite(at) || now - at > maxAgeMin * MIN || now < at - MIN || !land || typeof land.cap !== 'number' || !Number.isFinite(land.cap) || land.cap < 0) return null;
  const hosts = Array.isArray(land.ratchetHosts) ? land.ratchetHosts.filter((h): h is string => typeof h === 'string' && /^[\w.-]{1,64}$/u.test(h)) : [];
  return { cap: Math.floor(land.cap), ratchetHosts: hosts, why: typeof land.why === 'string' ? land.why : '' };
}

/** A consumer's read of a generic stage (test · impl · release): fresh cap (+ optional hostOrder) · null when stale/absent. */
function stageSlotsFrom(snapshot: unknown, stage: 'test' | 'impl' | 'release' | 'author', now: number, maxAgeMin: number): { cap: number; hostOrder: string[]; why: string } | null {
  const s = snapshot as Partial<StageSlotsSnapshot> | null;
  const at = typeof s?.at === 'string' ? Date.parse(s.at) : NaN;
  const st = s?.stages?.[stage] as Partial<StageSlotsSnapshotStage> | undefined;
  if (!Number.isFinite(at) || now - at > maxAgeMin * MIN || now < at - MIN || !st || typeof st.cap !== 'number' || !Number.isFinite(st.cap) || st.cap < 0) return null;
  const hostOrder = Array.isArray(st.hostOrder) ? st.hostOrder.filter((h): h is string => typeof h === 'string' && /^[\w.-]{1,64}$/u.test(h)) : [];
  return { cap: Math.floor(st.cap), hostOrder, why: typeof st.why === 'string' ? st.why : '' };
}

export const authorSlotsFrom = (snapshot: unknown, now: number, maxAgeMin: number) => {
  const s = snapshot as Partial<StageSlotsSnapshot> | null;
  return s?.stages?.author?.wired === true ? stageSlotsFrom(snapshot, 'author', now, maxAgeMin) : null;
};
export const testSlotsFrom = (snapshot: unknown, now: number, maxAgeMin: number) => stageSlotsFrom(snapshot, 'test', now, maxAgeMin);
/** STAGE-SLOTS-TICK-TIMEOUT-BUSY (12-15 18:2x: snapshot 20 min old → `liveTestSlots` null → the desk's pregate laneCap null = unlimited):
 *  a consumer read that never answers «no cap». Fresh → the guardian's cap. Stale (older than maxAgeMin · or dated in the future) →
 *  the last cap a fresh signal judged (`lastGoodCap`) or the stage floor, why «snapshot stale N min». No snapshot at all (a fresh
 *  install) → the stage policy start, bounded to floor…ceiling. Only a stage the snapshot cannot name stays null (caller's config). */
export function stageSlotsOrBound(snapshot: unknown, stage: 'test' | 'impl' | 'release', now: number, maxAgeMin: number,
  bound: { readonly floor: number; readonly start: number; readonly ceiling: number }): { cap: number; hostOrder: string[]; why: string } {
  const fresh = stageSlotsFrom(snapshot, stage, now, maxAgeMin);
  if (fresh) return fresh;
  const s = snapshot as Partial<StageSlotsSnapshot> | null;
  const at = typeof s?.at === 'string' ? Date.parse(s.at) : NaN;
  const st = s?.stages?.[stage] as Partial<StageSlotsSnapshotStage> | undefined;
  if (!Number.isFinite(at) || !st) return { cap: Math.min(bound.ceiling, Math.max(bound.floor, bound.start)), hostOrder: [], why: 'no snapshot yet · stage policy start' };
  const ageMin = Math.max(0, Math.round((now - at) / MIN));
  const good = typeof st.lastGoodCap === 'number' && Number.isFinite(st.lastGoodCap) && st.lastGoodCap >= 0 ? Math.floor(st.lastGoodCap) : null;
  const hostOrder = Array.isArray(st.hostOrder) ? st.hostOrder.filter((h): h is string => typeof h === 'string' && /^[\w.-]{1,64}$/u.test(h)) : [];
  return good === null
    ? { cap: bound.floor, hostOrder, why: `snapshot stale ${ageMin} min · floor ${bound.floor}` }
    : { cap: Math.min(bound.ceiling, Math.max(bound.floor, good)), hostOrder, why: `snapshot stale ${ageMin} min · lastGoodCap ${good}` };
}
export const implSlotsFrom = (snapshot: unknown, now: number, maxAgeMin: number) => stageSlotsFrom(snapshot, 'impl', now, maxAgeMin);
export const releaseSlotsFrom = (snapshot: unknown, now: number, maxAgeMin: number) => stageSlotsFrom(snapshot, 'release', now, maxAgeMin);

/** Per-stage wait p50 KPI map across all stages (guardian KPI readout). */
export function stageWaitP50Map(snapshot: StageSlotsSnapshot): Readonly<Record<Stage, number | null>> {
  const read = (st: StageSlotsSnapshot['stages'][Stage]): number | null => {
    const kpi = (st as { kpi?: { waitP50?: unknown } })?.kpi;
    return typeof kpi?.waitP50 === 'number' && Number.isFinite(kpi.waitP50) ? kpi.waitP50 : null;
  };
  return {
    land: read(snapshot.stages.land),
    test: read(snapshot.stages.test),
    impl: read(snapshot.stages.impl),
    review: read(snapshot.stages.review),
    release: read(snapshot.stages.release),
    author: read(snapshot.stages.author),
  };
}

/** A review consumer's read: the guardian's review cap when the snapshot is fresh · null = stale / absent / unwired. */
export function reviewSlotsFrom(snapshot: unknown, now: number, maxAgeMin: number): { cap: number; why: string } | null {
  const s = snapshot as Partial<StageSlotsSnapshot> | null;
  const at = typeof s?.at === 'string' ? Date.parse(s.at) : NaN;
  const st = s?.stages?.review as Partial<StageSlotsSnapshotReview> | undefined;
  if (!Number.isFinite(at) || now - at > maxAgeMin * MIN || now < at - MIN || !st || typeof st.cap !== 'number' || !Number.isFinite(st.cap) || st.cap < 1) return null;
  return { cap: Math.floor(st.cap), why: typeof st.why === 'string' ? st.why : '' };
}
