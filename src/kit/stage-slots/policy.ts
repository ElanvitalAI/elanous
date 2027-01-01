export const QUEUE_STAGES = ['fleet-impl', 'judge', 'repair', 'cheap-check', 'cleanup', 'gate', 'rail'] as const;
export const STAGES = ['review', 'land', 'release', 'impl', 'test', 'author', ...QUEUE_STAGES] as const;
export type Stage = typeof STAGES[number];

// ── policy ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RemoteLanePolicy {
  /** kit/resource-facts route purpose whose hosts form the lane (the land-time preflight hosts). */
  readonly routePurpose: string;
  /** Fixed land slots per host · null = MEASURED (LAND-SLOTS-NO-FIXED-BOUNDS): ⌊ncpu × headroom − load1⌋ from the guardian's host facts. */
  readonly slotsPerHost: number | null;
  readonly ramGbPerSlot?: number;
  readonly coresPerSlot?: number;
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
  readonly demandCeiling?: boolean;
  readonly demand?: { queue: string; waitP50: string; jobKind: string; scalerOwner: string };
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
  /** Maximum age of a review snapshot retained after missed guardian runs. */
  readonly staleHoldMaxMin?: number;
  /** PIPELINE-RNR-ONE-STREAM: the knob whose value in force is this stage's ceiling (COS decides it · graphs/contracts/pipeline.yaml
   *  stage knob) · null = the literal `ceiling` above. The live side reads it through the op-phase overlay (fail-open: the literal). */
  readonly ceilingKnob?: { readonly actor: string; readonly name: string } | null;
}
export interface CeilingAutoPolicy {
  readonly ttlMin: number;
  readonly evalWindowMin: number;
  readonly maxTimeoutShare: number;
  readonly ghMinShareLeft: number;
}
export interface StageSlotsPolicy {
  readonly outsideFailureClasses?: readonly string[];
  /** A wired stage's numbers · null = «미배선» (not connected yet). */
  readonly stages: Readonly<Record<Stage, StageCapPolicy | null>>;
  readonly snapshotMaxAgeMin: number;
  readonly kpiWindowMin: number;
  readonly signalsKeepRows: number;
  readonly signalsMaxBytes: number;
  readonly signalsMaxRowBytes: number;
  readonly ceilingAuto?: CeilingAutoPolicy;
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
    let s = stagesDoc[stage] as Record<string, unknown> | undefined;
    const queue = QUEUE_STAGES.some(key => key === stage);
    if ((queue || stage === 'author') && s === undefined) { stages[stage] = null; continue; } // Older deployed policy.
    if (!s || typeof s !== 'object') throw new Error(`stage-slots policy: stages.${stage} missing (declare it, wired: false when not connected)`);
    if (s.wired !== true) { stages[stage] = null; continue; }
    const p = `stages.${stage}`;
    let demand: StageCapPolicy['demand'];
    if (queue) {
      const defaults = v.queue_defaults as Record<string, unknown>;
      const source = s.demand as Record<string, unknown>;
      const scalerOwner = str(s, 'scaler_owner', p + '.scaler_owner');
      demand = { scalerOwner, jobKind: str(s.fleet as Record<string, unknown>, 'job_kind', p + '.fleet.job_kind'),
        queue: str(source, 'queue', p + '.demand.queue'), waitP50: str(source, 'wait_p50', p + '.demand.wait_p50') };
      s = { ...defaults, ...s, silence: { ...defaults.silence as object, owner: scalerOwner } };
      const ceiling = num(s, 'ceiling', p + '.ceiling', 1);
      s.start = Math.min(ceiling, num(s, 'start', p + '.start', 1));
      if (!(Number(s.wait_per_slot_up) > 0)) throw Error(`Invalid ${p}.wait_per_slot_up`);
    }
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
    if (s.demand_ceiling !== undefined && typeof s.demand_ceiling !== 'boolean') throw new Error(`stage-slots policy: invalid ${p}.demand_ceiling`);
    const cap: StageCapPolicy = {
      ...(demand && { demand }),
      ...(s.demand_ceiling === true && { demandCeiling: true }),
      // not-policy: floor 1 when absent = «a queue always gets a slot» (0 would stop landing · not a tuning number).
      start: num(s, 'start', `${p}.start`, 0), floor: opt('floor', 0) ?? 1, ceiling: opt('ceiling', 1) ?? Infinity,
      waitPerSlotUp: num(s, 'wait_per_slot_up', `${p}.wait_per_slot_up`, 0), sustainMin: Math.max(queue ? 0 : 1, timed('sustain_min')), stepUp: opt('step_up', 1),
      conflictRateDown: num(s, 'conflict_rate_down', `${p}.conflict_rate_down`, 0, 1), conflictWindowMin: num(s, 'conflict_window_min', `${p}.conflict_window_min`, 1),
      conflictMinAttempts: num(s, 'conflict_min_attempts', `${p}.conflict_min_attempts`, 1), stepDown: opt('step_down', 1),
      cooldownMin: timed('cooldown_min'), signalMaxAgeMin: num(s, 'signal_max_age_min', `${p}.signal_max_age_min`, 1),
      conflictClasses: classes as string[], ghMinShareLeft: num(s, 'gh_min_share_left', `${p}.gh_min_share_left`, 0, 1),
      remoteLane: lane === undefined ? null : {
        routePurpose: str(lane, 'route_purpose', `${p}.remote_lane.route_purpose`),
        slotsPerHost: lane.slots_per_host === undefined ? null : num(lane, 'slots_per_host', `${p}.remote_lane.slots_per_host`, 1), headroom: null,
        ...(lane.ram_gb_per_slot === undefined ? {} : { ramGbPerSlot: num(lane, 'ram_gb_per_slot', `${p}.remote_lane.ram_gb_per_slot`, 1) }),
        ...(lane.cores_per_slot === undefined ? {} : { coresPerSlot: num(lane, 'cores_per_slot', `${p}.remote_lane.cores_per_slot`, 1) }),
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
      ...(s.stale_hold_max_min === undefined ? {} : { staleHoldMaxMin: num(s, 'stale_hold_max_min', `${p}.stale_hold_max_min`, 0) }),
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
    outsideFailureClasses: Array.isArray(v.outside_failure_classes) ? v.outside_failure_classes.filter((c): c is string => typeof c === 'string' && !!c) : [],
    kpiWindowMin: num(v, 'kpi_window_min', 'kpi_window_min', 1),
    signalsKeepRows: num(v, 'signals_keep_rows', 'signals_keep_rows', 1),
    signalsMaxBytes: num(v, 'signals_max_bytes', 'signals_max_bytes', 1),
    signalsMaxRowBytes: num(v, 'signals_max_row_bytes', 'signals_max_row_bytes', 1),
    ...(v.ceiling_auto === undefined ? {} : {
      ceilingAuto: (() => {
        const ca = v.ceiling_auto as Record<string, unknown>;
        return {
          ttlMin: num(ca, 'ttl_min', 'ceiling_auto.ttl_min', 1),
          evalWindowMin: num(ca, 'eval_window_min', 'ceiling_auto.eval_window_min', 1),
          maxTimeoutShare: num(ca, 'max_timeout_share', 'ceiling_auto.max_timeout_share', 0, 1),
          ghMinShareLeft: num(ca, 'gh_min_share_left', 'ceiling_auto.gh_min_share_left', 0, 1),
        };
      })(),
    }),
  };
}
