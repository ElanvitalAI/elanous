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
// Stages: review · land · release · impl · test — only `land` is wired (graphs/policies/stage-slots.yaml `wired`). The others
// parse as «미배선» (no values · not a shadow): their fixed numbers keep living where they are until their own PR.

const MIN = 60_000; // not-policy: one minute in ms (unit conversion)
const round2 = (n: number): number => Math.round(n * 100) / 100;

export const STAGES = ['review', 'land', 'release', 'impl', 'test'] as const;
export type Stage = typeof STAGES[number];

// ── policy ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RemoteLanePolicy {
  /** kit/resource-facts route purpose whose hosts form the lane (the land-time preflight hosts). */
  readonly routePurpose: string;
  readonly slotsPerHost: number;
  readonly minOpenHosts: number;
  readonly incidentSeverity: string;
}
export interface StageCapPolicy {
  readonly start: number; readonly floor: number; readonly ceiling: number;
  readonly waitPerSlotUp: number; readonly sustainMin: number; readonly stepUp: number;
  readonly conflictRateDown: number; readonly conflictWindowMin: number; readonly conflictMinAttempts: number; readonly stepDown: number;
  readonly cooldownMin: number; readonly signalMaxAgeMin: number;
  readonly conflictClasses: readonly string[];
  readonly ghMinShareLeft: number;
  readonly remoteLane: RemoteLanePolicy;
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
    if (!s || typeof s !== 'object') throw new Error(`stage-slots policy: stages.${stage} missing (declare it, wired: false when not connected)`);
    if (s.wired !== true) { stages[stage] = null; continue; }
    const p = `stages.${stage}`;
    const lane = s.remote_lane as Record<string, unknown> | undefined;
    const classes = s.conflict_classes;
    if (!Array.isArray(classes) || !classes.every((c) => typeof c === 'string' && c)) throw new Error(`stage-slots policy: invalid ${p}.conflict_classes`);
    const cap: StageCapPolicy = {
      start: num(s, 'start', `${p}.start`, 0), floor: num(s, 'floor', `${p}.floor`, 0), ceiling: num(s, 'ceiling', `${p}.ceiling`, 1),
      waitPerSlotUp: num(s, 'wait_per_slot_up', `${p}.wait_per_slot_up`, 0), sustainMin: num(s, 'sustain_min', `${p}.sustain_min`, 1), stepUp: num(s, 'step_up', `${p}.step_up`, 1),
      conflictRateDown: num(s, 'conflict_rate_down', `${p}.conflict_rate_down`, 0, 1), conflictWindowMin: num(s, 'conflict_window_min', `${p}.conflict_window_min`, 1),
      conflictMinAttempts: num(s, 'conflict_min_attempts', `${p}.conflict_min_attempts`, 1), stepDown: num(s, 'step_down', `${p}.step_down`, 1),
      cooldownMin: num(s, 'cooldown_min', `${p}.cooldown_min`, 0), signalMaxAgeMin: num(s, 'signal_max_age_min', `${p}.signal_max_age_min`, 1),
      conflictClasses: classes as string[], ghMinShareLeft: num(s, 'gh_min_share_left', `${p}.gh_min_share_left`, 0, 1),
      remoteLane: {
        routePurpose: str(lane, 'route_purpose', `${p}.remote_lane.route_purpose`), slotsPerHost: num(lane, 'slots_per_host', `${p}.remote_lane.slots_per_host`, 1),
        minOpenHosts: num(lane, 'min_open_hosts', `${p}.remote_lane.min_open_hosts`, 0), incidentSeverity: str(lane, 'incident_severity', `${p}.remote_lane.incident_severity`),
      },
    };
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
 * Sustained = an anchor sample at least `windowMin` old (at most `maxGapMin` before the window start), no gap between
 * consecutive samples longer than `maxGapMin` since it (a silent signal breaks the run), and every one of those samples
 * passes `over`. The hand pool's up rule (kit/hand-pool-scale planPoolScale) and every stage cap use this one fold.
 */
export function sustainedOver<T extends { readonly at: number }>(samples: readonly T[], now: number, windowMin: number, maxGapMin: number, over: (s: T) => boolean): boolean {
  const start = now - windowMin * MIN;
  let anchorIdx = -1;
  for (let i = samples.length - 1; i >= 0; i--) if (samples[i]!.at <= start) { anchorIdx = i; break; }
  const run = anchorIdx >= 0 && start - samples[anchorIdx]!.at <= maxGapMin * MIN ? samples.slice(anchorIdx) : [];
  return run.length > 0 && run.every((s, i) => over(s) && (i === 0 || s.at - run[i - 1]!.at <= maxGapMin * MIN));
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
    out.push({ at, stage, waiting: o.waiting, cap: o.cap, done: typeof o.done === 'number' ? o.done : 0, refused });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The land graph tick → one land signal. waiting = this tick's «slots N full» waits · done = landed · refused = the refusal
 * rows the tick itself wrote (land-graph ledger rows at or after the tick start: `refused` events and new refuse / wait
 * decisions with a class) — a sticky refusal re-read every tick is not counted again.
 */
export function landSignalOf(tick: { readonly landed: readonly number[]; readonly decisions: ReadonlyArray<{ readonly action: string; readonly cls?: string; readonly why: string }> },
  rows: ReadonlyArray<{ readonly at: string; readonly event: string; readonly action?: string; readonly cls?: string }>, cap: number, tickStart: Date, at: Date): Record<string, unknown> {
  const waiting = tick.decisions.filter((d) => d.action === 'wait' && !d.cls && /^slots \d+ full$/u.test(d.why)).length;
  const refused: Record<string, number> = {};
  for (const r of rows) {
    if (!r.cls || Date.parse(r.at) < tickStart.getTime()) continue;
    if (r.event === 'refused' || (r.event === 'decision' && (r.action === 'refuse' || r.action === 'wait'))) refused[r.cls] = (refused[r.cls] ?? 0) + 1;
  }
  return { at: at.toISOString(), stage: 'land', waiting, cap, done: tick.landed.length, refused };
}

const conflictsOf = (s: StageSignal, classes: readonly string[]): number => classes.reduce((n, c) => n + (s.refused[c] ?? 0), 0);

/** Median of the waiting counts over the window · null = no signal in it (KPI «착지 슬롯 대기 p50»). */
export function waitP50(signals: readonly StageSignal[], now: number, windowMin: number): number | null {
  const xs = signals.filter((s) => s.at > now - windowMin * MIN && s.at <= now).map((s) => s.waiting).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid]! : round2((xs[mid - 1]! + xs[mid]!) / 2);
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

/** The land slots one host gives: min(slots_per_host, free host-slot leases). */
export const hostRoom = (h: LaneHost, p: Pick<RemoteLanePolicy, 'slotsPerHost'>): number =>
  !h.ok ? 0 : Math.max(0, Math.min(p.slotsPerHost, h.capacity === null ? p.slotsPerHost : h.capacity - h.active));

/** Open the least busy hosts until their room covers `need` (at least min_open_hosts) · close the rest. Input order = registry priority (ties). */
export function planRemoteLane(input: { hosts: readonly LaneHost[]; need: number; prevOpen: readonly string[]; policy: Pick<RemoteLanePolicy, 'slotsPerHost' | 'minOpenHosts'> }): LanePlan {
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
    why: !r.h.ok ? r.h.why : r.room === 0 ? `host-slot leases full (${r.h.active}/${r.h.capacity})` : 'not needed for the slot count' }));
  const known = new Map(rooms.map((r) => [r.h.host, r] as const));
  const dropped = input.prevOpen.filter((h) => !openSet.has(h)).flatMap((h) => {
    const r = known.get(h);
    if (!r) return [{ host: h, why: 'gone from the world registry' }];
    if (!r.h.ok) return [{ host: h, why: r.h.why }];
    if (r.room === 0) return [{ host: h, why: `host-slot leases full (${r.h.active}/${r.h.capacity})` }];
    return []; // closed because it is not needed — not a fault
  });
  return { open, room, roomAll: usable.reduce((n, r) => n + r.room, 0), closed, dropped };
}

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

export type StageCapBlock = 'no-signal' | 'cooldown' | 'ceiling' | 'floor' | 'host-room' | 'gh-budget';
export interface StageCapPlan {
  readonly stage: Stage;
  readonly cap: number;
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

export function planStageCap(input: {
  now: number; stage: Stage; policy: StageCapPolicy; signals: readonly StageSignal[];
  /** The cap in force (the previous snapshot) · null = none yet → policy.start. */
  current: number | null; lastChangeAt: number | null;
  /** The remote lane's total room over every routable host (the hard bound). */
  laneRoom: number;
  /** Share of the consumer's hourly GitHub budget left (0–1) · null = unknown (never blocks). */
  ghShareLeft: number | null;
}): StageCapPlan {
  const p = input.policy; const now = input.now;
  const prev = input.current ?? p.start;
  const clamp = (n: number) => Math.max(p.floor, Math.min(p.ceiling, n));
  const latest = input.signals.at(-1);
  const fresh = latest && now - latest.at <= p.signalMaxAgeMin * MIN ? latest : null;
  const win = input.signals.filter((s) => s.at > now - p.conflictWindowMin * MIN && s.at <= now);
  const conflicts = win.reduce((n, s) => n + conflictsOf(s, p.conflictClasses), 0);
  const attempts = win.reduce((n, s) => n + s.done, 0) + conflicts;
  const conflictRate = attempts ? round2(conflicts / attempts) : null;
  const waitPerSlot = fresh ? round2(fresh.waiting / Math.max(1, fresh.cap)) : null;
  const base = { stage: input.stage, prev, waitPerSlot, conflictRate, attempts };
  // The lane bound applies whatever the rule says: never more slots than the remote hosts can check (node-b full → fewer).
  const bound = (want: number, why: string, blocked?: StageCapBlock): StageCapPlan => {
    const c = clamp(want);
    if (c > input.laneRoom) {
      const cap = Math.max(0, Math.min(c, input.laneRoom));
      return { ...base, cap, delta: cap - prev, blocked: 'host-room', why: `${why} — 원격 착지 레인 여유 ${input.laneRoom} 슬롯에서 멈춤` };
    }
    return { ...base, cap: c, delta: c - prev, ...(blocked ? { blocked } : {}), why };
  };
  const head = `대기 ${fresh ? `${fresh.waiting} ÷ 슬롯 ${fresh.cap} = ${waitPerSlot}` : '?'} (목표 ≤ ${p.waitPerSlotUp}) · 충돌 거절 ${conflictRate === null ? '?' : `${Math.round(conflictRate * 100)}%`} (${conflicts}/${attempts} · 목표 ≤ ${Math.round(p.conflictRateDown * 100)}%)`;
  if (!fresh) return bound(prev, `${head} — 신호 없음(${latest ? `${Math.round((now - latest.at) / MIN)}분 전` : '없음'} > ${p.signalMaxAgeMin}분) · 그대로`, 'no-signal');
  const cooling = input.lastChangeAt !== null && now - input.lastChangeAt < p.cooldownMin * MIN;
  // Down first: conflicts mean too many lands at once on the same files.
  if (conflictRate !== null && attempts >= p.conflictMinAttempts && conflictRate > p.conflictRateDown) {
    if (cooling) return bound(prev, `${head} — 줄이려 했으나 직전 변경 ${Math.round((now - input.lastChangeAt!) / MIN)}분 전(${p.cooldownMin}분에 한 걸음)`, 'cooldown');
    if (prev <= p.floor) return bound(prev, `${head} — 하한 ${p.floor}`, 'floor');
    return bound(prev - p.stepDown, `${head} → 슬롯 −${Math.min(p.stepDown, prev - p.floor)}`);
  }
  if (sustainedOver(input.signals, now, p.sustainMin, p.signalMaxAgeMin, (s) => s.waiting / Math.max(1, s.cap) > p.waitPerSlotUp)) {
    if (cooling) return bound(prev, `${head} ${p.sustainMin}분 지속 — 직전 변경 ${Math.round((now - input.lastChangeAt!) / MIN)}분 전(${p.cooldownMin}분에 한 걸음)`, 'cooldown');
    if (input.ghShareLeft !== null && input.ghShareLeft < p.ghMinShareLeft) return bound(prev, `${head} ${p.sustainMin}분 지속 — GitHub 예산 남은 몫 ${Math.round(input.ghShareLeft * 100)}% < ${Math.round(p.ghMinShareLeft * 100)}%`, 'gh-budget');
    if (prev >= p.ceiling) return bound(prev, `${head} ${p.sustainMin}분 지속 — 상한 ${p.ceiling}`, 'ceiling');
    if (prev >= input.laneRoom) return bound(prev, `${head} ${p.sustainMin}분 지속`, 'host-room');
    return bound(prev + p.stepUp, `${head} ${p.sustainMin}분 지속 → 슬롯 +${Math.min(p.stepUp, p.ceiling - prev)}`);
  }
  return bound(prev, `${head} — 그대로`);
}

// ── one tick, pure (the live node and the sims run this same fold) ─────────────────────────────────────────────────────

export interface StageSlotsSnapshotLand {
  readonly cap: number; readonly prev: number; readonly delta: number; readonly blocked: StageCapBlock | null; readonly why: string;
  readonly changedAt: string | null;
  readonly kpi: { readonly waitP50: number | null; readonly waitPerSlot: number | null; readonly conflictRate: number | null };
  readonly lane: { readonly open: LanePlan['open']; readonly room: number; readonly roomAll: number; readonly closed: LanePlan['closed']; readonly dropped: LanePlan['dropped'] };
  /** The lane host for the n-th land of the next tick (cap entries). */
  readonly ratchetHosts: readonly string[];
}
export interface StageSlotsSnapshot {
  readonly at: string;
  readonly stages: Readonly<Record<Stage, StageSlotsSnapshotLand | { readonly wired: false }>>;
  readonly line: string;
}

/** The previous snapshot's land stage (cap · changedAt · open lane hosts) · nulls when absent or unreadable. */
export function previousLand(prev: unknown): { cap: number | null; changedAt: number | null; open: string[] } {
  const land = (prev as { stages?: { land?: Partial<StageSlotsSnapshotLand> } } | null)?.stages?.land;
  const cap = typeof land?.cap === 'number' && Number.isFinite(land.cap) ? land.cap : null;
  const changedAt = typeof land?.changedAt === 'string' && Number.isFinite(Date.parse(land.changedAt)) ? Date.parse(land.changedAt) : null;
  const open = Array.isArray(land?.lane?.open) ? land!.lane!.open.map((o) => o?.host).filter((h): h is string => typeof h === 'string') : [];
  return { cap, changedAt, open };
}

export function stageSlotsTick(input: {
  now: number; policy: StageSlotsPolicy; signalRows: readonly unknown[]; prev: unknown; hosts: readonly LaneHost[]; ghShareLeft: number | null;
}): { snapshot: StageSlotsSnapshot; plan: StageCapPlan | null; lane: LanePlan | null } {
  const stages = {} as Record<Stage, StageSlotsSnapshotLand | { wired: false }>;
  for (const s of STAGES) stages[s] = { wired: false };
  const p = input.policy.stages.land;
  if (!p) return { snapshot: { at: new Date(input.now).toISOString(), stages, line: '착지 슬롯 미배선' }, plan: null, lane: null };
  const signals = stageSignals(input.signalRows, 'land');
  const prev = previousLand(input.prev);
  const all = planRemoteLane({ hosts: input.hosts, need: Number.MAX_SAFE_INTEGER, prevOpen: [], policy: p.remoteLane });
  // No snapshot yet → the cap the consumer last ran with (its old fixed number · 8 at 20:59), not the policy start: the first
  // tick of the allocator must not halve a hand-raised count before the pressure says so.
  const current = prev.cap ?? signals.at(-1)?.cap ?? null;
  const plan = planStageCap({ now: input.now, stage: 'land', policy: p, signals, current, lastChangeAt: prev.changedAt, laneRoom: all.roomAll, ghShareLeft: input.ghShareLeft });
  const lane = planRemoteLane({ hosts: input.hosts, need: plan.cap, prevOpen: prev.open, policy: p.remoteLane });
  const changedAt = plan.delta !== 0 ? new Date(input.now).toISOString() : prev.changedAt !== null ? new Date(prev.changedAt).toISOString() : null;
  const kpi = { waitP50: waitP50(signals, input.now, input.policy.kpiWindowMin), waitPerSlot: plan.waitPerSlot, conflictRate: plan.conflictRate };
  stages.land = { cap: plan.cap, prev: plan.prev, delta: plan.delta, blocked: plan.blocked ?? null, why: plan.why, changedAt, kpi,
    lane: { open: lane.open, room: lane.room, roomAll: lane.roomAll, closed: lane.closed, dropped: lane.dropped }, ratchetHosts: ratchetOrder(lane.open, plan.cap) };
  const line = `착지 슬롯 ${plan.prev}→${plan.cap}${plan.blocked ? ` [${plan.blocked}]` : ''} · 대기 p50 ${kpi.waitP50 ?? '?'} · 원격 레인 ${lane.open.map((o) => `${o.host}:${o.room}`).join(',') || '없음'}${lane.dropped.length ? ` · 닫힘 ${lane.dropped.map((d) => d.host).join(',')}` : ''}`;
  return { snapshot: { at: new Date(input.now).toISOString(), stages, line }, plan, lane };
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
