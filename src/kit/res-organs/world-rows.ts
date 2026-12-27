// kit/res-organs/world-rows — GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL (대표 12-09 09:2x «수호자·COS 는 제대로 동작이 같이 되어야 한다»).
//
// S: 12-09 the guardian brain took 58 turns in 24 h and acted twice. Its table said «수요 0» while the gate desk's test-run queue was
//    437 and the desk's scale-up asks sat unanswered for 828 min; aws2 was stopped by its own lease graph but stayed «ready»; 9 broken
//    spot rows stayed lane candidates; a stage clamp cut «test ?→1» from a 28-min-old snapshot; new spots ran codex on the exhausted
//    default account's credit path. The brain kept naming the same missing organs (credential-renew · host-revive · registry-reconcile).
// C: the facet (resourceFacet) only saw idle hands · VM lease hygiene · swarm TTL — the desk, the host liveness, the accounts on each
//    host and the clamp inputs were not rows, so the closed choice table was empty and a missing row was silence, not an incident.
// Q: what does the brain need in its table so its picks are non-empty and correct against the live state?
// A: five REQUIRED row families (desk · spot fleet graph · hosts · accounts · clamps) read every pulse · each family that cannot be read
//    or is older than its policy age = one incident (never a silent 0) · each bad row offers the guardian's own door action on it:
//    spot-launch · spot-retire · host-quarantine · spot-onboard · account-lease · clamp-clear · registry-reconcile. The doors and every
//    number live in graphs/policies/guardian-world-rows.yaml (one source) · this file is pure (the live readers: ./world-rows-live.ts).
//    Each act is logged and judged after outcome_after_min (healed = its row left the table · no-effect = still there); a clamp that made
//    its stage's queue grow (and whose host is not overloaded) is undone automatically.
//
// 세 얼굴: 관측 = the rows ⊕ the brain facts lines «세계 표 …» ⊕ <stateRoot>/loop-agents/guardian/world-actions.jsonl / 판단 근거 =
//   guardian-world-rows.yaml thresholds ⊕ the row facts / 수복과 인계 = the door actions (each has an undo in the policy) · an
//   unobservable family = an elan contradiction to OP (the brain turn runs with the incident in its causes).
import { parse } from 'yaml';
import type { Row } from '../../loop-agent/v3/resource-check.js';
import type { CapsuleTerminationRecord, HostAccountReading } from '../resource-facts/llm-account-self-check.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

// ── policy (graphs/policies/guardian-world-rows.yaml) ─────────────────────────────────────────────────────────────────────
export interface DoorStep { readonly argv: readonly string[]; readonly expect?: string; readonly timeoutSec: number; readonly detach: boolean }
export interface DoorAction { readonly steps: readonly DoorStep[]; readonly undo: string }
export interface WorldRowsPolicy {
  readonly deskMaxAgeMin: number;
  readonly askUnfilledMin: number;
  readonly spotGraphMaxAgeMin: number;
  readonly hostSeenStaleMin: number;
  readonly laneHealth: readonly string[];
  readonly brokenHealth: readonly string[];
  readonly accountHighPct: number;
  readonly accountSwitchMaxPct: number;
  readonly accountLeaseMinLeftH: number;
  readonly clampInputMaxAgeMin: number;
  readonly clampHarmQueueGrowth: number;
  readonly hqLoadPerCpuMax: number;
  readonly outcomeAfterMin: number;
  /** at most this many choices per action in one table (the rest wait for the next pulse · the line says how many) */
  readonly choicesPerActionMax: number;
  readonly forbidArgv: readonly string[];
  readonly doors: Readonly<Record<string, DoorAction>>;
  /** PIPELINE-OUTPUT-DROP-ESCALATION: each stage's expected output · each supervising loop's tick freshness · hypotheses to verify */
  readonly pipeline: PipelinePolicy;
  /** BODY-WIDE (대표 09:2x «몸 = 엘란이 기거하는 곳 전부»): the body kinds the world ledger tracks and how many broken ones are tolerated */
  /** memory → reflex (CHAOS-ARMY reinjection: «사건 뒤 기억을 안 씀 → MTTR 감소 0»): every healed outcome is a lesson `world:<action>` ·
   *  promote_after of them = one learned.md item · a learned action in reflex_actions runs at once on its row (no brain turn) */
  readonly learn: { readonly promoteAfter: number; readonly reflexActions: readonly string[]; readonly demoteAfter: number; readonly retireAfter: number; readonly hostActions: readonly string[] };
  /** LAUNCH-ON-LIVE-SUPPLY: a body receipt's life and the load a handed-out host may carry */
  readonly bodyReceipt: { readonly ttlMin: number; readonly loadPerCpuMax: number };
  /** WORKTREE-CHURN-FSEVENTS: the trees of one repo (count over count_max = worktree-reclaim) */
  readonly worktrees: { readonly repoGit: string; readonly originMain: string; readonly countMax: number; readonly minAgeH: number; readonly maxPerRun: number; readonly keepPrefixes: readonly string[]; readonly load1Max?: number; readonly maxRunSec?: number };
  readonly bodies: { readonly kinds: readonly string[]; readonly zombieMax: number; readonly unregisteredMax: number; readonly noOwnerMax: number; readonly sweepMaxAgeMin: number };
}
/** One cause to suspect: a read-only check (argv · the substring that confirms it) and the act that follows a confirmation. */
export interface Hypothesis { readonly id: string; readonly text: string; readonly verify: readonly string[]; readonly confirm: string; readonly act: readonly string[] }
export interface OutputExpect { readonly measure: string; readonly atLeast: number; readonly owner: string; readonly hypotheses: readonly Hypothesis[] }
export interface TickExpect { readonly graph: string; readonly maxAgeMin: number; readonly owner: string; readonly hypotheses: readonly Hypothesis[] }
export interface PipelinePolicy { readonly snapshotMaxAgeMin: number; readonly expect: readonly OutputExpect[]; readonly ticks: readonly TickExpect[]; readonly unconfirmed: readonly string[]; readonly verifyTimeoutSec: number }
export const WORLD_ACTIONS = ['spot-launch', 'spot-retire', 'host-quarantine', 'host-revive', 'spot-onboard', 'account-lease', 'clamp-clear', 'registry-reconcile', 'suspect', 'body-sweep', 'worktree-reclaim', 'disk-reclaim'] as const;
export type WorldAction = typeof WORLD_ACTIONS[number];

export function parseWorldRowsPolicy(text: string, vars: Readonly<Record<string, string>> = {}): { policy: WorldRowsPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let j: Obj;
  try { const v = parse(text) as unknown; if (!isObj(v)) return { policy: null, errors: ['not a mapping'] }; j = v; } catch (e) { return { policy: null, errors: [`bad yaml ${String(e).slice(0, 120)}`] }; }
  const t = isObj(j.thresholds) ? j.thresholds : {};
  const need = ['desk_max_age_min', 'ask_unfilled_min', 'spot_graph_max_age_min', 'host_seen_stale_min', 'account_high_pct', 'account_switch_max_pct',
    'account_lease_min_left_h', 'clamp_input_max_age_min', 'clamp_harm_queue_growth', 'hq_load_per_cpu_max', 'outcome_after_min', 'choices_per_action_max'];
  for (const k of need) if (typeof t[k] !== 'number') errors.push(`thresholds.${k}: number required`);
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const doors: Record<string, DoorAction> = {};
  const rawDoors = isObj(j.doors) ? j.doors : {};
  for (const a of WORLD_ACTIONS) {
    const d = rawDoors[a];
    if (a === 'clamp-clear' || a === 'suspect' || a === 'host-revive') continue;   // clamp-clear: in-process (the guardian's own file) · suspect: the hypotheses below are its steps
    if (a === 'disk-reclaim' && d === undefined) continue;   // GUARDIAN-SITUATION-BOARD-HEAL: the board ladder's door · optional (older policies have none)
    if (!isObj(d) || !Array.isArray(d.steps) || !d.steps.length) { errors.push(`doors.${a}: steps required`); continue; }
    const steps: DoorStep[] = [];
    for (const [i, s] of d.steps.entries()) {
      if (!isObj(s) || !Array.isArray(s.argv) || !s.argv.every(x => typeof x === 'string') || !s.argv.length) { errors.push(`doors.${a}.steps[${i}].argv: string list required`); continue; }
      steps.push({ argv: s.argv as string[], ...(typeof s.expect === 'string' ? { expect: s.expect } : {}), timeoutSec: num(s.timeout_sec, 60), detach: s.detach === true });
    }
    doors[a] = { steps, undo: typeof d.undo === 'string' ? d.undo : '' };
  }
  const hyps = (v: unknown, where: string): Hypothesis[] => {
    if (!Array.isArray(v) || v.length < 3) { errors.push(`${where}.hypotheses: three or more required (원인 가설 셋)`); return []; }
    return v.flatMap((h, i) => {
      if (!isObj(h) || typeof h.id !== 'string' || typeof h.text !== 'string' || typeof h.confirm !== 'string' || !Array.isArray(h.verify) || !Array.isArray(h.act)) { errors.push(`${where}.hypotheses[${i}]: id · text · verify[] · confirm · act[] required`); return []; }
      return [{ id: h.id, text: h.text, verify: h.verify.map(String), confirm: h.confirm, act: h.act.map(String) }];
    });
  };
  const pj = isObj(j.pipeline) ? j.pipeline : {};
  const pipeline: PipelinePolicy = {
    snapshotMaxAgeMin: num(pj.snapshot_max_age_min, 0),
    expect: (Array.isArray(pj.expect) ? pj.expect : []).flatMap((e, i) => (isObj(e) && typeof e.measure === 'string' && typeof e.at_least === 'number' && typeof e.owner === 'string'
      ? [{ measure: e.measure, atLeast: e.at_least, owner: e.owner, hypotheses: hyps(e.hypotheses, `pipeline.expect[${i}]`) }] : (errors.push(`pipeline.expect[${i}]: measure · at_least · owner required`), []))),
    ticks: (Array.isArray(pj.ticks) ? pj.ticks : []).flatMap((e, i) => (isObj(e) && typeof e.graph === 'string' && typeof e.max_age_min === 'number' && typeof e.owner === 'string'
      ? [{ graph: e.graph, maxAgeMin: e.max_age_min, owner: e.owner, hypotheses: hyps(e.hypotheses, `pipeline.ticks[${i}]`) }] : (errors.push(`pipeline.ticks[${i}]: graph · max_age_min · owner required`), []))),
    unconfirmed: Array.isArray(pj.unconfirmed) ? pj.unconfirmed.map(String) : [], verifyTimeoutSec: num(pj.verify_timeout_sec, 0),
  };
  if (!pipeline.unconfirmed.length || !pipeline.verifyTimeoutSec) errors.push('pipeline.unconfirmed (argv) · verify_timeout_sec required');
  if (!pipeline.snapshotMaxAgeMin) errors.push('pipeline.snapshot_max_age_min: number required');
  const bj = isObj(j.bodies) ? j.bodies : {};
  const bodies = { kinds: list(bj.kinds), zombieMax: num(bj.zombie_max, -1), unregisteredMax: num(bj.unregistered_max, -1), noOwnerMax: num(bj.no_owner_max, -1), sweepMaxAgeMin: num(bj.sweep_max_age_min, 0) };
  if (!bodies.kinds.length || bodies.zombieMax < 0 || bodies.unregisteredMax < 0 || bodies.noOwnerMax < 0 || !bodies.sweepMaxAgeMin) errors.push('bodies: kinds · zombie_max · unregistered_max · no_owner_max · sweep_max_age_min required');
  const wj = isObj(j.worktrees) ? j.worktrees : {};
  const expand = (v: unknown): string => (typeof v === 'string' ? v.replace(/\{(\w+)\}/gu, (m, k: string) => vars[k] ?? m) : '');
  const worktrees = { repoGit: expand(wj.repo_git), originMain: typeof wj.origin_main === 'string' ? wj.origin_main : '', countMax: num(wj.count_max, 0), minAgeH: num(wj.min_age_h, 0), maxPerRun: num(wj.max_per_run, 0),
    ...(num(wj.load1_max, 0) > 0 ? { load1Max: num(wj.load1_max, 0) } : {}), ...(num(wj.max_run_sec, 0) > 0 ? { maxRunSec: num(wj.max_run_sec, 0) } : {}),
    keepPrefixes: (Array.isArray(wj.keep_prefixes) ? wj.keep_prefixes : []).map(expand).filter(Boolean) };
  if (!worktrees.repoGit || /\{\w+\}/u.test(worktrees.repoGit) || !worktrees.originMain || !worktrees.countMax || !worktrees.minAgeH || !worktrees.maxPerRun) errors.push('worktrees: repo_git · origin_main · count_max · min_age_h · max_per_run required');
  const lj = isObj(j.learn) ? j.learn : {};
  const learn = { promoteAfter: num(lj.promote_after, 0), reflexActions: list(lj.reflex_actions).filter(a => (WORLD_ACTIONS as readonly string[]).includes(a)),
    demoteAfter: num(lj.demote_after, 0), retireAfter: num(lj.retire_after, 0), hostActions: list(lj.host_actions).filter(a => (WORLD_ACTIONS as readonly string[]).includes(a)) };
  if (!learn.promoteAfter) errors.push('learn.promote_after: number required');
  // WORLD-REFLEX-DEMOTE: a reflex without an end retried 524× per spot — the end is required, never a code default
  if (!learn.demoteAfter) errors.push('learn.demote_after: number required');
  if (!learn.retireAfter || learn.retireAfter <= learn.demoteAfter) errors.push('learn.retire_after: number above demote_after required');
  if (!learn.hostActions.length) errors.push('learn.host_actions: the actions whose target is a host (at least one)');
  const bj2 = isObj(j.body_receipt) ? j.body_receipt : {};
  const bodyReceipt = { ttlMin: num(bj2.ttl_min, 0), loadPerCpuMax: num(bj2.load_per_cpu_max, 0) };
  if (!bodyReceipt.ttlMin || !bodyReceipt.loadPerCpuMax) errors.push('body_receipt: ttl_min · load_per_cpu_max required');
  const policy: WorldRowsPolicy = {
    deskMaxAgeMin: num(t.desk_max_age_min, 0), askUnfilledMin: num(t.ask_unfilled_min, 0), spotGraphMaxAgeMin: num(t.spot_graph_max_age_min, 0),
    hostSeenStaleMin: num(t.host_seen_stale_min, 0), laneHealth: list(t.lane_health), brokenHealth: list(t.broken_health),
    accountHighPct: num(t.account_high_pct, 0), accountSwitchMaxPct: num(t.account_switch_max_pct, 0), accountLeaseMinLeftH: num(t.account_lease_min_left_h, 0),
    clampInputMaxAgeMin: num(t.clamp_input_max_age_min, 0), clampHarmQueueGrowth: num(t.clamp_harm_queue_growth, 0), hqLoadPerCpuMax: num(t.hq_load_per_cpu_max, 0),
    outcomeAfterMin: num(t.outcome_after_min, 0), choicesPerActionMax: num(t.choices_per_action_max, 0), forbidArgv: list(j.forbid_argv), doors, pipeline, bodies, worktrees, bodyReceipt, learn,
  };
  if (!policy.laneHealth.length) errors.push('thresholds.lane_health: list required');
  if (!policy.brokenHealth.length) errors.push('thresholds.broken_health: list required');
  return { policy: errors.length ? null : policy, errors };
}

// ── views (each family: the reading, or why it could not be read) ─────────────────────────────────────────────────────────
export type Seen<T> = T | { readonly unobservable: string };
export const isUnobs = <T>(v: Seen<T>): v is { readonly unobservable: string } => isObj(v) && typeof (v as Obj).unobservable === 'string';
/** The reading of a family, or null when it is unobservable. */
export const readingOf = <T>(v: Seen<T>): T | null => (isUnobs(v) ? null : v as T);

export interface DeskLane { readonly lane: string; readonly queued: number; readonly room: number; readonly running: number }
export interface DeskAsk { readonly id: string; readonly lane: string; readonly at: string; readonly slots: number; readonly decision: 'none' | 'approved' | 'partial' | 'refused' | 'expired'; readonly granted: number; readonly why: string }
export interface DeskView { readonly at: string; readonly lanes: readonly DeskLane[]; readonly asks: readonly DeskAsk[] }
export interface SpotGraphView { readonly lastAt: string | null; readonly deferred: string | null }
export interface HostView {
  readonly host: string; readonly spot: boolean; readonly hq: boolean; readonly state: string;
  /** the registry health the lane selectors read (ready · degraded · down …) */
  readonly health: string;
  /** the guardian's live grade of the host (healthy · unhealthy · reserved …) · absent = the registry health */
  readonly liveHealth?: string;
  /** newest time a probe of this guardian reached the host (null = never) */
  readonly lastSeenAt: string | null;
  /** this guardian probes the host (a host outside the probe set is never judged unseen — no reading is not «down») */
  readonly probed: boolean;
  readonly reachable?: boolean; // current probe, independent of the last successful reading
  /** the host's newest RES lease state (stopped · failed · active …) · null = no lease (an owned machine) */
  readonly leaseState: string | null;
  /** when that lease reached its state (stoppedAt · else requestedAt) — a probe that reached the host after it means the host is back */
  readonly leaseAt?: string | null;
  readonly load1: number | null; readonly ncpu: number | null;
  /** the last spot-onboard verdict of this guardian (null = never verified) */
  readonly onboard: { readonly at: string; readonly ok: boolean; readonly failed: readonly string[] } | null;
}
export interface AccountUse { readonly provider: string; readonly account: string; readonly usedPct: number | null }
export interface HostLease { readonly host: string; readonly provider: string; readonly account: string; readonly expiresAt: string }
export interface AccountsView {
  readonly usage: readonly AccountUse[];
  readonly leases: readonly HostLease[];
  readonly usageAt: string;
  /** Optional host/capsule account readings (including unleased accounts) for live self-check. */
  readonly readings?: readonly HostAccountReading[];
}
export interface ClampView {
  readonly stage: string; readonly cap: number; readonly from: number | null; readonly at: string; readonly until: string; readonly why: string;
  /** age of the cap reading the clamp was cut from, at cut time (null = unknown) */
  readonly inputAgeMin: number | null;
  /** the stage's queue when the clamp was cut and now (null = unknown) */
  readonly queueAt: number | null; readonly queueNow: number | null;
  /** the hosts in the clamped stage's lane and whether any is overloaded now (null = unknown) */
  readonly laneOverloaded: boolean | null;
}
export interface WorldInput {
  readonly desk: Seen<DeskView>; readonly spotGraph: Seen<SpotGraphView>; readonly hosts: Seen<readonly HostView[]>;
  readonly accounts: Seen<AccountsView>; readonly clamps: Seen<readonly ClampView[]>;
  readonly registryDrift: number | null;
  /** the pipeline check's last stage measures (pipeline-check last.json) */
  readonly pipeline?: Seen<PipelineView>;
  /** each supervising loop's last successful tick */
  readonly ticks?: Seen<readonly TickView[]>;
  /** the world ledger's body counts per kind */
  readonly bodies?: Seen<BodiesView>;
  /** the worktree count of the repo (git worktree list) */
  readonly worktrees?: Seen<{ readonly total: number; readonly byRoot: Readonly<Record<string, number>> }>;
  /** Optional recent capsule termination records for no-change termination spike self-check. */
  readonly capsuleTerminations?: readonly CapsuleTerminationRecord[];
  readonly nowMs: number;
}
export interface PipelineView { readonly at: string; readonly measures: Readonly<Record<string, number | null>> }
export interface TickView { readonly graph: string; readonly lastDoneAt: string | null; readonly lastStatus: string | null; readonly lastError: string | null }
export interface BodiesView { readonly sweptAt: string | null; readonly kinds: Readonly<Record<string, { readonly live: number; readonly zombie: number; readonly unregistered: number; readonly noOwner: number }>> }
export interface Choice { readonly action: WorldAction; readonly target: string; readonly why: string }
export interface WorldRowsResult {
  readonly rows: Row[];
  readonly choices: Choice[];
  /** stages whose clamp hurt (queue grew · lane not overloaded) — undone by the pulse at once, no brain turn */
  readonly harmfulClamps: string[];
  /** required families missing or stale — one elan contradiction line (empty = none) */
  readonly incidents: string[];
  readonly demand: number;
  readonly lines: string[];
}

const ageMin = (iso: string | null | undefined, nowMs: number): number | null => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? (nowMs - t) / 60_000 : null; };
const r1 = (n: number): number => Math.round(n);

/** The healthiest account of a provider (lowest used share, known) other than `not` · null = none under `maxPct`. Pure. */
export function healthiestAccount(usage: readonly AccountUse[], provider: string, maxPct: number, not: string | null): AccountUse | null {
  const c = usage.filter(u => u.provider === provider && u.account !== not && u.usedPct !== null && u.usedPct <= maxPct).sort((a, b) => a.usedPct! - b.usedPct! || a.account.localeCompare(b.account));
  return c[0] ?? null;
}

/** The required world rows → rows · the closed choice table · incidents. Pure. */
export function worldRows(input: WorldInput, p: WorldRowsPolicy): WorldRowsResult {
  const rows: Row[] = []; const choices: Choice[] = []; const incidents: string[] = []; const lines: string[] = []; const harmfulClamps: string[] = [];
  const add = (c: Choice): void => { if (!choices.some(x => x.action === c.action && x.target === c.target)) choices.push(c); };
  const now = input.nowMs;

  // ① desk: lanes over room ⊕ scale-up asks the lease pool did not fill
  let unfilledLanes: string[] = [];
  const desk = readingOf(input.desk);
  if (!desk) incidents.push(`desk-unobservable: 작업대 줄·증설 요청을 못 읽음 (${(input.desk as { unobservable: string }).unobservable})`);
  else {
    const dAge = ageMin(desk.at, now);
    if (dAge === null || dAge > p.deskMaxAgeMin) incidents.push(`desk-stale: 작업대 마지막 틱 ${dAge === null ? '모름' : `${r1(dAge)}분 전`} > ${p.deskMaxAgeMin}분`);
    const latest = new Map<string, DeskAsk>();
    for (const a of desk.asks) latest.set(a.lane, a);
    // the oldest ask of the current unfilled streak per lane (a filled answer ends the streak)
    const streak = new Map<string, string>();
    for (const a of desk.asks) {
      const filled = a.decision === 'approved' || (a.decision === 'partial' && a.granted >= a.slots);
      if (filled) streak.delete(a.lane); else if (!streak.has(a.lane)) streak.set(a.lane, a.at);
    }
    for (const l of desk.lanes) {
      const over = Math.max(0, l.queued - l.room);
      const ask = latest.get(l.lane);
      const since = streak.get(l.lane) ?? null; const unfilledMin = ageMin(since, now);
      const status = over > 0 && unfilledMin !== null ? 'starved' : over > 0 ? 'over' : 'ok';
      rows.push({ kind: 'world-desk', id: `desk:${l.lane}`, owner: 'GATE-DESK', status, facts: { queued: l.queued, room: l.room, running: l.running, over, unfilledMin: unfilledMin === null ? null : r1(unfilledMin), lastAsk: ask ? `${ask.decision} ${ask.why}`.slice(0, 80) : null } });
      if (status === 'starved' && unfilledMin! >= p.askUnfilledMin) {
        unfilledLanes = [...unfilledLanes, l.lane];
        add({ action: 'spot-launch', target: `desk:${l.lane}`, why: `작업대 ${l.lane} 줄 ${l.queued} · room ${l.room} · 증설 요청 미충족 ${r1(unfilledMin!)}분 (${ask?.decision ?? '?'}: ${(ask?.why ?? '').slice(0, 40)})` });
      }
    }
    const asksOpen = [...streak.entries()].map(([lane, at]) => `${lane} ${r1(ageMin(at, now) ?? 0)}분`);
    lines.push(`세계 표 · 작업대 — ${desk.lanes.map(l => `${l.lane} 줄 ${l.queued}/room ${l.room}`).join(' · ') || '레인 없음'} · 미충족 증설 ${asksOpen.join(' · ') || '0'}`);
  }

  // ② the spot fleet graph that answers the desk's asks (12-09: deferred by hq_max for hours — nothing launched)
  const sg = readingOf(input.spotGraph);
  if (!sg) incidents.push(`spot-graph-unobservable: 스팟 함대 그래프 상태를 못 읽음 (${(input.spotGraph as { unobservable: string }).unobservable})`);
  else {
    const g = ageMin(sg.lastAt, now);
    const stale = g === null || g > p.spotGraphMaxAgeMin;
    rows.push({ kind: 'world-spot-graph', id: 'spot-graph', owner: 'GUARDIAN', status: stale ? 'stale' : 'ok', facts: { ageMin: g === null ? null : r1(g), deferred: sg.deferred } });
    if (stale && unfilledLanes.length) incidents.push(`spot-graph-stale: 스팟 함대 그래프 마지막 실행 ${g === null ? '없음' : `${r1(g)}분 전`}${sg.deferred ? ` (${sg.deferred.slice(0, 60)})` : ''} — 작업대 증설 요청이 아무 데도 안 간다`);
    lines.push(`세계 표 · 스팟 그래프 — ${g === null ? '실행 없음' : `${r1(g)}분 전`}${sg.deferred ? ` · 미뤄짐 ${sg.deferred.slice(0, 50)}` : ''}`);
  }

  // ③ hosts: lane-eligible but not alive (lease stopped · never/long unseen) · broken spots still listed · spots not fully onboarded
  const hostList = readingOf(input.hosts);
  if (!hostList) incidents.push(`hosts-unobservable: 호스트 원장·탐침을 못 읽음 (${(input.hosts as { unobservable: string }).unobservable})`);
  else {
    let dead = 0; let broken = 0; let unboarded = 0; let hot = 0;
    for (const h of hostList) {
      if (h.state !== 'active') continue;
      const seen = ageMin(h.lastSeenAt, now);
      const inLane = p.laneHealth.includes(h.health);
      const leaseDown = h.reachable !== true && (h.leaseState === 'stopped' || h.leaseState === 'failed') && !(h.lastSeenAt && h.leaseAt && Date.parse(h.lastSeenAt) > Date.parse(h.leaseAt) + 60_000);
      const unseen = h.probed && (seen === null || seen > p.hostSeenStaleMin);
      const ratio = h.load1 !== null && h.ncpu ? h.load1 / h.ncpu : null;
      let status = 'ok';
      if (h.spot && p.brokenHealth.includes(h.liveHealth ?? h.health)) {
        status = 'broken-spot'; broken++;
        // Its health already keeps new work away. Retiring takes its tags and lanes, so it waits for a real absence: on 12-23 five spots that had
        // answered 1 to 10 minutes before were retired, four of them by one break in HQ's own link, and people put them back by hand.
        if (leaseDown || seen === null || seen > p.hostSeenStaleMin) add({ action: 'spot-retire', target: h.host, why: `스팟 ${h.host} ${h.liveHealth ?? h.health} 인데 원장 active — 후보에서 내린다` });
      } else if (inLane && (leaseDown || unseen) && !h.hq) {
        status = 'dead-in-lane'; dead++;
        add({ action: 'host-quarantine', target: h.host, why: `${h.host} ${h.health} 인데 ${leaseDown ? `임대 ${h.leaseState}` : seen === null ? '탐침이 한 번도 못 닿음' : `${r1(seen!)}분 못 닿음`} — 모든 레인에서 뺀다` });
      } else if (h.spot && inLane && !leaseDown && !unseen && (!h.onboard || !h.onboard.ok)) {
        status = 'onboard-incomplete'; unboarded++;
        add({ action: 'spot-onboard', target: h.host, why: `스팟 ${h.host} 편입 미완 — ${h.onboard ? `실패 ${h.onboard.failed.join('·')}` : '검사 기록 없음'} (정의 = guardian-spot-workers.yaml onboard.done · 릴레이 호스트)` });
      }
      // A failed probe can precede quarantine. Keep recovery available after the registry marks the host down.
      if (h.probed && h.reachable === false && !h.spot && !h.hq && !leaseDown && (inLane || p.brokenHealth.includes(h.health))) {
        if (status === 'ok') status = 'unreachable';
        add({ action: 'host-revive', target: h.host, why: `${h.host} did not answer. Repair its tailnet route and verify the load probe.` });
      }
      if (h.hq && ratio !== null && ratio > p.hqLoadPerCpuMax) { hot++; incidents.push(`hq-overload: 본부 ${h.host} load/ncpu ${ratio.toFixed(2)} > ${p.hqLoadPerCpuMax}`); }
      if (status !== 'ok' || h.spot || h.hq) rows.push({ kind: 'world-host', id: h.host, owner: 'GUARDIAN', status, lastSeen: h.lastSeenAt,
        facts: { health: h.health, live: h.liveHealth ?? null, spot: h.spot, lease: h.leaseState, seenMin: seen === null ? null : r1(seen), loadPerCpu: ratio === null ? null : Math.round(ratio * 100) / 100, onboard: h.onboard ? (h.onboard.ok ? 'ok' : h.onboard.failed.join('·')) : null } });
    }
    lines.push(`세계 표 · 호스트 — 레인 안 죽은 호스트 ${dead} · 고장 스팟 ${broken} · 편입 미완 스팟 ${unboarded}${hot ? ` · 본부 과부하 ${hot}` : ''}`);
  }
  if (input.registryDrift !== null && input.registryDrift > 0) add({ action: 'registry-reconcile', target: 'registry', why: `원장 어긋남 ${input.registryDrift} 행 — 안전한 수리만 적용` });

  // ④ accounts on each host (lease-aware): the leased account is spent / the lease runs out → lease the healthiest one
  const acc = readingOf(input.accounts);
  if (!acc) incidents.push(`accounts-unobservable: 호스트별 LLM 계정 사용량을 못 읽음 (${(input.accounts as { unobservable: string }).unobservable})`);
  else {
    const a = acc; const parts: string[] = [];
    for (const l of a.leases) {
      const use = a.usage.find(u => u.provider === l.provider && u.account === l.account)?.usedPct ?? null;
      const leftH = (Date.parse(l.expiresAt) - now) / 3_600_000;
      const spent = use !== null && use >= p.accountHighPct;
      const lapsing = Number.isFinite(leftH) && leftH < p.accountLeaseMinLeftH;
      const best = spent || lapsing ? healthiestAccount(a.usage, l.provider, p.accountSwitchMaxPct, spent ? l.account : null) : null;
      const status = spent ? 'spent' : lapsing ? 'lapsing' : 'ok';
      rows.push({ kind: 'world-account', id: `${l.host}:${l.provider}`, owner: 'GUARDIAN', status, facts: { account: l.account, usedPct: use, leftH: Math.round(leftH * 10) / 10, best: best?.account ?? null } });
      parts.push(`${l.host} ${l.provider}/${l.account} ${use === null ? '?' : `${use}%`}`);
      if (best && status !== 'ok') add({ action: 'account-lease', target: l.host, why: `${l.host} ${l.provider}/${l.account} ${spent ? `${use}% 소진` : `임대 ${Math.max(0, Math.round(leftH * 10) / 10)}h 남음`} → ${best.account} ${best.usedPct}% 로 임대` });
    }
    const uAge = ageMin(a.usageAt, now);
    if (uAge === null || uAge > p.deskMaxAgeMin) incidents.push(`accounts-stale: 계정 사용량 ${uAge === null ? '시각 모름' : `${r1(uAge)}분 전`}`);
    lines.push(`세계 표 · 계정 — ${a.usage.map(u => `${u.provider}/${u.account} ${u.usedPct ?? '?'}%`).join(' · ').slice(0, 220)} · 호스트 임대 ${parts.length}`);
  }

  // ⑤ clamps: cut from a stale / unknown reading · or the stage's queue grew while its lane was not overloaded (harm → undo now)
  const clampList = readingOf(input.clamps);
  if (!clampList) incidents.push(`clamps-unobservable: 단계 clamp 를 못 읽음 (${(input.clamps as { unobservable: string }).unobservable})`);
  else {
    for (const c of clampList) {
      if (Date.parse(c.until) <= now) continue;
      const badInput = c.from === null || c.inputAgeMin === null || c.inputAgeMin > p.clampInputMaxAgeMin;
      const grew = c.queueAt !== null && c.queueNow !== null && c.queueNow > c.queueAt * (1 + p.clampHarmQueueGrowth) && c.queueNow > c.queueAt;
      const harm = grew && c.laneOverloaded === false;
      const status = harm ? 'harmful' : badInput ? 'stale-input' : 'ok';
      rows.push({ kind: 'world-clamp', id: `clamp:${c.stage}`, owner: 'GUARDIAN', status, facts: { cap: c.cap, from: c.from, inputAgeMin: c.inputAgeMin === null ? null : r1(c.inputAgeMin), queueAt: c.queueAt, queueNow: c.queueNow, laneOverloaded: c.laneOverloaded, why: c.why.slice(0, 60) } });
      if (harm) harmfulClamps.push(c.stage);
      else if (badInput) add({ action: 'clamp-clear', target: c.stage, why: `clamp ${c.stage} ${c.from ?? '?'}→${c.cap} 의 입력이 ${c.inputAgeMin === null ? '모름' : `${r1(c.inputAgeMin)}분 낡음`} — 근거 없는 줄이기` });
    }
    lines.push(`세계 표 · clamp — ${clampList.filter(c => Date.parse(c.until) > now).map(c => `${c.stage} ${c.from ?? '?'}→${c.cap}`).join(' · ') || '없음'}${harmfulClamps.length ? ` · 해로움 ${harmfulClamps.join('·')} (되돌림)` : ''}`);
  }
  // ⑥ pipeline output (PIPELINE-OUTPUT-DROP-ESCALATION · 대표 09:3x «이벤트를 정확히 안 보고 의심하지 않는 구조가 문제»): a stage below its
  //    expected output · zero output · a supervising loop whose tick stopped = a «suspicion» — its hypotheses are verified and acted on
  if (input.pipeline !== undefined) {
    const pv = readingOf(input.pipeline);
    if (!pv) incidents.push(`pipeline-unobservable: 파이프라인 단계 출력을 못 읽음 (${(input.pipeline as { unobservable: string }).unobservable})`);
    else {
      const age = ageMin(pv.at, now);
      if (age === null || age > p.pipeline.snapshotMaxAgeMin) incidents.push(`pipeline-stale: 파이프라인 점검 ${age === null ? '시각 모름' : `${r1(age)}분 전`} > ${p.pipeline.snapshotMaxAgeMin}분 — 출력을 못 본다`);
      const parts: string[] = [];
      for (const e of p.pipeline.expect) {
        const v = pv.measures[e.measure];
        const status = v === null || v === undefined ? 'unknown' : v === 0 ? 'zero' : v < e.atLeast ? 'drop' : 'ok';
        rows.push({ kind: 'world-pipeline', id: `pipeline:${e.measure}`, owner: e.owner, status, facts: { value: v ?? null, atLeast: e.atLeast } });
        parts.push(`${e.measure} ${v ?? '?'}/${e.atLeast}`);
        if (status === 'unknown') incidents.push(`pipeline-blind: ${e.measure} 값 없음`);
        else if (status !== 'ok') add({ action: 'suspect', target: `pipeline:${e.measure}`, why: `${e.measure} ${v} < 기대 ${e.atLeast}${status === 'zero' ? ' (0 출력)' : ''} — 가설 ${e.hypotheses.map(h => h.id).join('·')} 검증 → 집행 (주인 ${e.owner})` });
      }
      lines.push(`세계 표 · 파이프라인 — ${parts.join(' · ')}${age === null ? '' : ` (${r1(age)}분 전)`}`);
    }
  }
  if (input.ticks !== undefined) {
    const tv = readingOf(input.ticks);
    if (!tv) incidents.push(`ticks-unobservable: 감독 루프 틱을 못 읽음 (${(input.ticks as { unobservable: string }).unobservable})`);
    else {
      const parts: string[] = [];
      for (const e of p.pipeline.ticks) {
        const t = tv.find(x => x.graph === e.graph) ?? null;
        const age = ageMin(t?.lastDoneAt ?? null, now);
        const stalled = age === null || age > e.maxAgeMin;
        rows.push({ kind: 'world-tick', id: `tick:${e.graph}`, owner: e.owner, status: stalled ? 'stalled' : 'ok', facts: { ageMin: age === null ? null : r1(age), maxAgeMin: e.maxAgeMin, lastStatus: t?.lastStatus ?? null, lastError: (t?.lastError ?? '').slice(0, 80) || null } });
        parts.push(`${e.graph} ${age === null ? '없음' : `${r1(age)}분`}`);
        if (stalled) add({ action: 'suspect', target: `tick:${e.graph}`, why: `${e.graph} 마지막 성공 틱 ${age === null ? '없음' : `${r1(age)}분 전`} > ${e.maxAgeMin}분${t?.lastStatus ? ` (지금 ${t.lastStatus}${t.lastError ? `: ${t.lastError.slice(0, 50)}` : ''})` : ''} — 가설 ${e.hypotheses.map(h => h.id).join('·')} 검증 → 집행 (주인 ${e.owner})` });
      }
      lines.push(`세계 표 · 감독 틱 — ${parts.join(' · ')}`);
    }
  }
  // ⑦ bodies (대표 09:2x «몸 = 엘란이 기거하는 곳 전부 — 캡슐 · TA · Pod · 손탭 · 하니스 자식 · 서브에이전트»): the world ledger's rows per body
  //    kind — zombies (registered, not beating) · unregistered (running, no owner registered it) · no owner · a stale sweep = blind
  if (input.bodies !== undefined) {
    const bv = readingOf(input.bodies);
    if (!bv) incidents.push(`bodies-unobservable: 몸 원장을 못 읽음 (${(input.bodies as { unobservable: string }).unobservable})`);
    else {
      const sweep = ageMin(bv.sweptAt, now);
      const tot = { zombie: 0, unregistered: 0, noOwner: 0 };
      for (const k of p.bodies.kinds) {
        const c = bv.kinds[k] ?? { live: 0, zombie: 0, unregistered: 0, noOwner: 0 };
        tot.zombie += c.zombie; tot.unregistered += c.unregistered; tot.noOwner += c.noOwner;
        rows.push({ kind: 'world-body', id: `body:${k}`, owner: 'GUARDIAN', status: c.zombie || c.unregistered || c.noOwner ? 'dirty' : 'ok', facts: { ...c } });
      }
      if (sweep === null || sweep > p.bodies.sweepMaxAgeMin) add({ action: 'body-sweep', target: 'world', why: `몸 원장 마지막 sweep ${sweep === null ? '없음' : `${r1(sweep)}분 전`} > ${p.bodies.sweepMaxAgeMin}분 — 다시 훑는다` });
      if (tot.zombie > p.bodies.zombieMax || tot.unregistered > p.bodies.unregisteredMax || tot.noOwner > p.bodies.noOwnerMax)
        incidents.push(`bodies-dirty: 좀비 ${tot.zombie}/${p.bodies.zombieMax} · 미등록 ${tot.unregistered}/${p.bodies.unregisteredMax} · 주인 없음 ${tot.noOwner}/${p.bodies.noOwnerMax} (${p.bodies.kinds.join('·')})`);
      lines.push(`세계 표 · 몸 — 좀비 ${tot.zombie} · 미등록 ${tot.unregistered} · 주인 없음 ${tot.noOwner}${sweep === null ? '' : ` · sweep ${r1(sweep)}분 전`}`);
    }
  }

  // ⑧ worktrees (WORKTREE-CHURN-FSEVENTS): every checkout is ~30k files watched by fseventsd — over count_max = reclaim idle · clean · merged
  if (input.worktrees !== undefined) {
    const wv = readingOf(input.worktrees);
    if (!wv) incidents.push(`worktrees-unobservable: 워크트리 목록을 못 읽음 (${(input.worktrees as { unobservable: string }).unobservable})`);
    else {
      const over = wv.total > p.worktrees.countMax;
      rows.push({ kind: 'world-worktrees', id: 'worktrees', owner: 'GUARDIAN', status: over ? 'over' : 'ok', facts: { total: wv.total, max: p.worktrees.countMax, byRoot: wv.byRoot } });
      if (over) add({ action: 'worktree-reclaim', target: 'hq', why: `워크트리 ${wv.total} > ${p.worktrees.countMax} (${Object.entries(wv.byRoot).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(' · ')}) — 쉬고·깨끗·병합된·${p.worktrees.minAgeH}h+ 트리 회수` });
      lines.push(`세계 표 · 워크트리 — ${wv.total}/${p.worktrees.countMax}`);
    }
  }

  // one table stays readable: at most choices_per_action_max per action (the demand still counts every bad row)
  const per = new Map<string, number>(); const shown: Choice[] = []; const held = new Map<string, number>();
  for (const c of choices) { const n = per.get(c.action) ?? 0; per.set(c.action, n + 1); if (n < p.choicesPerActionMax) shown.push(c); else held.set(c.action, (held.get(c.action) ?? 0) + 1); }
  if (held.size) lines.push(`세계 표 · 다음 맥박으로 — ${[...held].map(([a, n]) => `${a} ${n}`).join(' · ')}`);
  return { rows, choices: shown, harmfulClamps, incidents, demand: choices.length + harmfulClamps.length + incidents.length, lines };
}

// ── act: door argv with the target filled in (the forbid list refuses release/cut/push words) ──────────────────────────────
export function doorArgv(step: DoorStep, vars: Readonly<Record<string, string>>, forbid: readonly string[]): { argv: string[] } | { refused: string } {
  const argv = step.argv.map(a => a.replace(/\{(\w+)\}/gu, (_, k: string) => vars[k] ?? `{${k}}`));
  const left = argv.find(a => /\{\w+\}/u.test(a));
  if (left) return { refused: `채우지 못한 자리 ${left}` };
  const bad = argv.find(a => forbid.includes(a));
  if (bad) return { refused: `금지어 ${bad}` };
  return { argv };
}
export interface DoorExec { (argv: readonly string[], o: { timeoutSec: number; detach: boolean }): { status: number | null; out: string } }
/** Run one door action's steps in order — the first failing step (rc ≠ 0 · expect missing) stops it. Returns the failed checks. */
export function runDoor(d: DoorAction, vars: Readonly<Record<string, string>>, forbid: readonly string[], exec: DoorExec): { ok: boolean; line: string; failed: string[] } {
  const done: string[] = [];
  for (const [i, s] of d.steps.entries()) {
    const a = doorArgv(s, vars, forbid);
    const name = `#${i + 1} ${(('argv' in a ? a.argv : s.argv).slice(0, 3)).join(' ')}`;
    if ('refused' in a) return { ok: false, line: `${name} 거절 — ${a.refused}`, failed: [name] };
    let r: { status: number | null; out: string };
    try { r = exec(a.argv, { timeoutSec: s.timeoutSec, detach: s.detach }); } catch (e) { r = { status: null, out: String(e) }; }
    if (r.status !== 0) return { ok: false, line: `${[...done, name].join(' → ')} rc=${r.status ?? '?'} ${r.out.trim().split('\n').pop()?.slice(0, 100) ?? ''}`, failed: [name] };
    const expect = s.expect ? s.expect.replace(/\{(\w+)\}/gu, (_, k: string) => vars[k] ?? `{${k}}`) : null;
    if (expect && !r.out.includes(expect)) return { ok: false, line: `${[...done, name].join(' → ')} 기대 «${expect}» 없음`, failed: [name] };
    done.push(name);
  }
  return { ok: true, line: done.join(' → '), failed: [] };
}

// ── measure: every act is judged after outcome_after_min ─────────────────────────────────────────────────────────────────
export interface ActRow { readonly at: string; readonly action: string; readonly target: string; readonly ok: boolean; readonly line: string; readonly via: 'brain' | 'auto'; readonly hypotheses?: readonly HypothesisEvidence[] }
export interface OutcomeRow { readonly at: string; readonly action: string; readonly target: string; readonly actAt: string; readonly outcome: 'healed' | 'no-effect' | 'failed' }
/** Acts past `afterMin` with no outcome yet → healed (its choice left the table) · no-effect (still offered) · failed (the act failed). Pure. */
export function dueOutcomes(acts: readonly ActRow[], judged: ReadonlySet<string>, stillOffered: (action: string, target: string) => boolean, nowMs: number, afterMin: number,
  defer: (action: string, target: string) => boolean = () => false): OutcomeRow[] {
  const at = new Date(nowMs).toISOString();
  // GUARDIAN-SITUATION-BOARD-HEAL: a deferred act (its target unobserved this pulse) stays unjudged — judged on a later reading
  return acts.filter(a => !judged.has(`${a.action}:${a.target}:${a.at}`) && nowMs - Date.parse(a.at) >= afterMin * 60_000 && !defer(a.action, a.target))
    .map(a => ({ at, action: a.action, target: a.target, actAt: a.at, outcome: !a.ok ? 'failed' : stillOffered(a.action, a.target) ? 'no-effect' : 'healed' }));
}

// ── suspect: verify each hypothesis (read-only check · a substring confirms it) → act on the confirmed ones ───────────────────
export interface HypothesisEvidence {
  readonly id: string;
  readonly hypothesis: string;
  readonly owner: string;
  readonly verify: readonly string[];
  readonly status: number | null;
  readonly verdict: 'confirmed' | 'refuted' | 'unobserved';
  readonly remediation?: readonly string[];
  readonly actionStatus?: number | null;
}
export interface SuspectResult { readonly hypotheses: readonly HypothesisEvidence[]; readonly unobserved: readonly string[]; readonly confirmed: readonly string[]; readonly refuted: readonly string[]; readonly acted: readonly string[]; readonly line: string }
export function hypothesesFor(p: WorldRowsPolicy, target: string): { owner: string; hypotheses: readonly Hypothesis[] } | null {
  const [kind, id] = [target.slice(0, target.indexOf(':')), target.slice(target.indexOf(':') + 1)];
  const e = kind === 'pipeline' ? p.pipeline.expect.find(x => x.measure === id) : kind === 'tick' ? p.pipeline.ticks.find(x => x.graph === id) : undefined;
  return e ? { owner: e.owner, hypotheses: e.hypotheses } : null;
}
export function runSuspect(hs: readonly Hypothesis[], vars: Readonly<Record<string, string>>, forbid: readonly string[], exec: DoorExec, timeoutSec: number, unconfirmed: readonly string[] = []): SuspectResult {
  const hypotheses: HypothesisEvidence[] = [];
  const unobserved: string[] = [];
  const confirmed: string[] = []; const refuted: string[] = []; const acted: string[] = [];
  for (const h of hs) {
    const v = doorArgv({ argv: h.verify, timeoutSec, detach: false }, vars, forbid);
    if ('refused' in v) { hypotheses.push({ id: h.id, hypothesis: h.text, owner: vars.owner ?? '', verify: h.verify, status: null, verdict: 'unobserved' }); unobserved.push(h.id); continue; }
    let r: { status: number | null; out: string };
    try { r = exec(v.argv, { timeoutSec, detach: false }); } catch (e) { r = { status: null, out: String(e) }; }
    const confirm = h.confirm.replace(/\{(\w+)\}/gu, (_, k: string) => vars[k] ?? `{${k}}`);
    const verdict = r.status !== 0 ? 'unobserved' : r.out.includes(confirm) ? 'confirmed' : 'refuted';
    const evidence: HypothesisEvidence = { id: h.id, hypothesis: h.text, owner: vars.owner ?? '', verify: v.argv, status: r.status, verdict };
    hypotheses.push(evidence);
    if (verdict !== 'confirmed') { (verdict === 'unobserved' ? unobserved : refuted).push(h.id); continue; }
    confirmed.push(h.id);
    const a = doorArgv({ argv: h.act, timeoutSec, detach: false }, { ...vars, hypothesis: `${h.id}: ${h.text}` }, forbid);
    if ('refused' in a) { acted.push(`${h.id} 집행 거절(${a.refused})`); continue; }
    let x: { status: number | null; out: string };
    try { x = exec(a.argv, { timeoutSec, detach: false }); } catch (e) { x = { status: null, out: String(e) }; }
    hypotheses[hypotheses.length - 1] = { ...evidence, remediation: a.argv, actionStatus: x.status };
    acted.push(`${h.id} ${x.status === 0 ? '집행' : `집행 실패 rc=${x.status ?? '?'}`}`);
  }
  // every hypothesis refuted = the cause is unknown — never silence: the owner gets the suspicion with what was ruled out
  if (!confirmed.length && unconfirmed.length) {
    const a = doorArgv({ argv: unconfirmed, timeoutSec, detach: false }, { ...vars, hypothesis: unobserved.length ? `Unobserved: ${unobserved.join(', ')}; refuted: ${refuted.join(', ')}` : `가설 ${refuted.join('·')} 모두 기각` }, forbid);
    if ('refused' in a) acted.push(`미확인 인계 거절(${a.refused})`);
    else { let x: { status: number | null; out: string }; try { x = exec(a.argv, { timeoutSec, detach: false }); } catch (e) { x = { status: null, out: String(e) }; } acted.push(`미확인 인계 ${x.status === 0 ? 'ok' : `실패 rc=${x.status ?? '?'}`}`); }
  }
  return { hypotheses, unobserved, confirmed, refuted, acted, line: `확인 ${confirmed.join('·') || '0'} · 기각 ${refuted.join('·') || '0'} · unobserved ${unobserved.join('·') || '0'} · ${acted.join(' · ') || '집행 0'}` };
}

// ── memory → reflex ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const worldLessonPattern = (action: string): string => `world:${action}`;
// WORLD-REFLEX-DEMOTE (RCA-1211 R4 d): promote_after had no way down — spot-onboard ran 3,927 times (failed 967 · no-effect 885),
// 524 on each of two 12-06 spots, with 0 quarantine and 0 incident. A reflex now has an end: strikes per (action, target) = judged
// failed/no-effect outcomes in a row (newest back to the last healed) · demote_after → the reflex stops for that target and the target
// is quarantined · retire_after → spot-retire · one incident line each · an action whose last demote_after outcomes are all bad leaves
// the reflex set (the brain may still pick it · a healed outcome promotes it back).
const bad = (o: OutcomeRow): boolean => o.outcome !== 'healed';
/** Failed/no-effect outcomes in a row for each `action:target` (newest back to the last healed). Pure. */
export function reflexStrikes(outcomes: readonly OutcomeRow[]): Map<string, number> {
  const by = new Map<string, OutcomeRow[]>();
  for (const o of outcomes) { const k = `${o.action}:${o.target}`; (by.get(k) ?? by.set(k, []).get(k)!).push(o); }
  const out = new Map<string, number>();
  for (const [k, rows] of by) {
    const sorted = [...rows].sort((a, b) => b.actAt.localeCompare(a.actAt));
    let n = 0; for (const o of sorted) { if (!bad(o)) break; n++; }
    out.set(k, n);
  }
  return out;
}
/** Actions whose last `n` judged outcomes (any target) are all failed/no-effect — out of the reflex set. Pure. */
export function demotedActions(outcomes: readonly OutcomeRow[], n: number): Set<string> {
  const by = new Map<string, OutcomeRow[]>();
  for (const o of outcomes) (by.get(o.action) ?? by.set(o.action, []).get(o.action)!).push(o);
  const out = new Set<string>();
  for (const [a, rows] of by) { const last = [...rows].sort((x, y) => y.actAt.localeCompare(x.actAt)).slice(0, n); if (last.length >= n && last.every(bad)) out.add(a); }
  return out;
}
export interface HeldChoice { readonly choice: Choice; readonly strikes: number; readonly step: 'quarantine' | 'retire' }
/** Pure: learned reflexes minus demoted actions → now · choices whose target struck out → held (never re-run: the pulse quarantines or
 *  retires the target and writes one incident) · the rest → brain. */
export function reflexLadder(choices: readonly Choice[], learned: ReadonlySet<string>, outcomes: readonly OutcomeRow[], learn: WorldRowsPolicy['learn'], hostTargets: ReadonlySet<string> = new Set(), spotTargets: ReadonlySet<string> = new Set()): { now: Choice[]; brain: Choice[]; held: HeldChoice[]; demoted: string[]; incidents: string[] } {
  const strikes = reflexStrikes(outcomes);
  const demoted = demotedActions(outcomes, learn.demoteAfter);
  const held: HeldChoice[] = [];
  const rest: Choice[] = [];
  const struckOther: Choice[] = [];
  for (const c of choices) {
    const n = strikes.get(`${c.action}:${c.target}`) ?? 0;
    // only a repeatable act on a HOST row strikes out into quarantine (quarantine / retire are the ladder's own steps) · retire only for
    // a spot · a non-host target (a clamp · a sweep · a tick) that struck out is not re-run as a reflex but never becomes a host door
    if (n >= learn.demoteAfter && learn.hostActions.includes(c.action) && hostTargets.has(c.target)) held.push({ choice: c, strikes: n, step: n >= learn.retireAfter && spotTargets.has(c.target) ? 'retire' : 'quarantine' });
    else if (n >= learn.demoteAfter) { struckOther.push(c); rest.push(c); }
    else rest.push(c);
  }
  const live = new Set([...learned].filter(a => !demoted.has(a)));
  const picked = reflexPicks(rest, live, learn.reflexActions);
  // a struck-out non-host choice goes to the brain (never an automatic re-run)
  const now = picked.now.filter(c => !struckOther.includes(c));
  const brain = [...picked.brain, ...picked.now.filter(c => struckOther.includes(c))];
  const incidents = held.map(h => `reflex-demoted: ${h.choice.action} ${h.choice.target} ${h.strikes}회 연속 실패 → ${h.step === 'retire' ? '퇴역' : '격리'} (OP)`);
  return { now, brain, held, demoted: [...demoted].filter(a => learned.has(a)).sort(), incidents };
}
/** Pure: the choices a learned reflex runs now (action learned ⊕ allowed as a reflex) — the rest stay for the brain. */
export function reflexPicks(choices: readonly Choice[], learned: ReadonlySet<string>, reflexActions: readonly string[]): { now: Choice[]; brain: Choice[] } {
  const now = choices.filter(c => learned.has(c.action) && reflexActions.includes(c.action));
  return { now, brain: choices.filter(c => !now.includes(c)) };
}
