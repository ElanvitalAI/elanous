// STAGE-SLOTS-BY-PRESSURE — the live deps of the stage slot allocator (kit/stage-slots/index.ts).
// Reads: the policy (graphs/policies/stage-slots.yaml) · the consumers' signal rows ({stateRoot}/loop-agents/guardian/
// stage-signals.jsonl) · the world registry (kit/resource-facts) · the RES host-slot ledger (slot-capacity-policy · active
// leases) · the gh-governor ledger (the land graph lane's hourly GraphQL use) · the previous snapshot.
// Writes: the snapshot ({stateRoot}/loop-agents/guardian/stage-slots.json = the graph's goal) · one incident per dropped lane host.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { eligibility, PURPOSE_ROLE, isRoutePurpose, resourceFacts } from '../resource-facts/index.js';
import { carriedSignalOf, landSlotsFrom, parseStageSlotsPolicy, reviewSignalOf, reviewSlotsFrom, stageSignals, stageSlotsTick, type LaneHost, type ReviewInput, type StageSilence, type StageSlotsPolicy, type StageSlotsSnapshot, type ThroughputGap } from './index.js';

const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const stageSlotsPolicyPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'stage-slots.yaml');
const guardianDir = (stateRoot = elanousStateRoot()): string => join(stateRoot, 'loop-agents', 'guardian');
export const stageSlotsSnapshotPath = (stateRoot?: string): string => join(guardianDir(stateRoot), 'stage-slots.json');
export const stageSignalsPath = (stateRoot?: string): string => join(guardianDir(stateRoot), 'stage-signals.jsonl');

export function liveStageSlotsPolicy(path = stageSlotsPolicyPath()): StageSlotsPolicy {
  return parseStageSlotsPolicy(parse(readFileSync(path, 'utf8')));
}

const readJson = (path: string): unknown => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

/** The signal rows (one JSON object per line · unreadable lines skipped). */
export function readStageSignals(path = stageSignalsPath()): unknown[] {
  if (!existsSync(path)) return [];
  const out: unknown[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* torn line */ } }
  return out;
}

/** A consumer's signal row (fail-open: false = not written). Keeps the newest signals_keep_rows rows. */
export function recordStageSignal(row: Record<string, unknown>, opts: { path?: string; keepRows?: number } = {}): boolean {
  const path = opts.path ?? stageSignalsPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(row)}\n`);
    const keep = opts.keepRows ?? liveStageSlotsPolicy().signalsKeepRows;
    const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim());
    if (lines.length > keep) { writeFileSync(`${path}.tmp`, `${lines.slice(-keep).join('\n')}\n`); renameSync(`${path}.tmp`, path); }
    return true;
  } catch { return false; }
}

/** The lane hosts: every registry host with the route purpose's role, its eligibility and its RES host-slot numbers. */
export function liveLaneHosts(purpose: string): LaneHost[] {
  if (!isRoutePurpose(purpose)) throw new Error(`stage-slots policy: remote_lane.route_purpose ${purpose} is not a route purpose`);
  const facts = resourceFacts();
  let capOf = (_h: string): number | null => null;
  let activeOf = (_h: string): number => 0;
  try {
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const events = r.readResourceLedger(r.resourceLedgerPath());
    const active = new Map<string, number>();
    for (const l of r.slotLeaseRecords(events)) if (l.kind === 'host' && l.state === 'active') active.set(l.host, (active.get(l.host) ?? 0) + 1);
    capOf = (h) => r.latestSlotCapacityPolicy(events, 'host', h)?.capacity ?? null;
    activeOf = (h) => active.get(h) ?? 0;
  } catch { /* no RES ledger: slots_per_host alone bounds each host */ }
  return facts.hosts.filter((f) => f.roles.includes(PURPOSE_ROLE[purpose])).map((f) => {
    const e = eligibility(f, purpose);
    return { host: f.host, ok: e.ok, why: e.why, capacity: capOf(f.host), active: activeOf(f.host) };
  });
}

/** Share (0–1) of the land graph lane's hourly GraphQL budget left · null = no lane / no governor (never blocks). */
export function liveLandGhShareLeft(): number | null {
  try {
    const g = require('../gh-governor/index.js') as typeof import('../gh-governor/index.js');
    const d = g.liveGhGovernorDeps();
    if (!d) return null;
    const actor = 'graph:land-graph'; // the land graph's lane handle (graph runner actor graph:<id>/<runId> · gh-governor.yaml lanes)
    const lane = g.laneOf(d.policy, actor);
    if (!lane || lane.graphqlPerHour <= 0) return null;
    const used = g.graphqlUseLastHour(d, { seat: d.seat, actor, lane }).lane;
    return Math.max(0, 1 - used / lane.graphqlPerHour);
  } catch { return null; }
}

// ── throughput targets (graphs/policies/throughput-targets.yaml · the one place) ─────────────────────────────────────────

export interface ThroughputTargets { readonly landsPerHour: number; readonly greensPerHour: number }
export const throughputTargetsPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'throughput-targets.yaml');
/** Parse the targets file · a missing / non-positive number throws (no invented target). */
export function parseThroughputTargets(doc: unknown): ThroughputTargets {
  const t = ((doc && typeof doc === 'object' ? (doc as Record<string, unknown>).targets : null) ?? {}) as Record<string, unknown>;
  const n = (k: string): number => { const v = t[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`throughput-targets policy: invalid targets.${k}`); return v; };
  return { landsPerHour: n('lands_per_hour'), greensPerHour: n('greens_per_hour') };
}
export function liveThroughputTargets(path = throughputTargetsPath()): ThroughputTargets {
  return parseThroughputTargets(parse(readFileSync(path, 'utf8')));
}

/** Measured lands/h · greens/h: the pulse's newest verdict row (`eln pulse throughput` · {stateRoot}/loops/throughput-controller.jsonl)
 *  when it is at most `maxAgeMin` old · else lands = the land graph's own lands in the signal rows of the last hour · greens unmeasured. */
export function measuredThroughput(stateRoot: string, signalRows: readonly unknown[], now: number, maxAgeMin = 90): { lands: number | null; greens: number | null; from: string } {
  const p = join(stateRoot, 'loops', 'throughput-controller.jsonl');
  try {
    const lines = existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').slice(-50).reverse() : [];
    for (const l of lines) {
      const r = (() => { try { return JSON.parse(l) as { at?: string; lands?: unknown; greens?: unknown }; } catch { return null; } })();
      const at = r?.at ? Date.parse(r.at) : NaN;
      if (!r || !Number.isFinite(at) || typeof r.lands !== 'number') continue;
      if (now - at > maxAgeMin * 60_000) break;
      return { lands: r.lands, greens: typeof r.greens === 'number' ? r.greens : null, from: `pulse ${r.at!.slice(11, 16)}Z` };
    }
  } catch { /* unreadable pulse ledger → the signal rows */ }
  const rows = (signalRows as Array<Record<string, unknown> | null>).filter((r): r is Record<string, unknown> => !!r && r.stage === 'land' && !r.carried && typeof r.at === 'string' && Date.parse(r.at) > now - 60 * 60_000);
  return rows.length ? { lands: rows.reduce((n, r) => n + (typeof r.done === 'number' ? r.done : 0), 0), greens: null, from: 'land signal rows (1h)' } : { lands: null, greens: null, from: 'unmeasured' };
}

// ── busy consumer · review measure (the allocator's own signal rows) ───────────────────────────────────────────────────

/** The land tick lock is held by a live process (a long tick is busy, not silent). */
export function landTickBusy(stateRoot = elanousStateRoot()): boolean {
  try {
    const pid = Number(readFileSync(join(stateRoot, 'land-graph', 'tick.lock'), 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
  } catch { return false; }
}

const reviewSlotRoot = (): string => process.env.ELANOUS_REVIEW_SLOT_ROOT
  ?? join((require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js')).seatStateRoot(), 'OP', 'review-acp-slots');
const reviewResultsDir = (): string => join((require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js')).getElanousConfigDir(), 'review-results');
/** A saved review that died on a provider overload (the provider's own words in the saved result). */
export const OVERLOAD_RE = /overload|rate.?limit|too many requests|\b429\b|capacity/iu;

/** The review stage's measure since `sinceMs`: reads the ONE review stage ledger (`stage-ledger/review.jsonl` ·
 *  REVIEW-STAGE-ONE-LEDGER) when present; falls back to legacy review-acp-slots + review-results scan otherwise. */
export function measureReviewActivity(sinceMs: number, opts: { slotRoot?: string; resultsDir?: string; stateRoot?: string; nowMs?: number; pidAlive?: (pid: number) => boolean } = {}): { inflight: number; done: number; overload: number; waiting?: number } {
  if (!opts.slotRoot && !opts.resultsDir) {
    try {
      const { readGuardianReviewActivityLive } = require('../stage-ledger/review-live.js') as typeof import('../stage-ledger/review-live.js');
      const fromLedger = readGuardianReviewActivityLive(opts.stateRoot ?? elanousStateRoot(), sinceMs, opts.nowMs ?? Date.now(), { ...(opts.pidAlive ? { pidAlive: opts.pidAlive } : {}) });
      if (fromLedger) return fromLedger;
    } catch { /* fall back to legacy scan */ }
  }
  let inflight = 0; let done = 0; let overload = 0;
  try { inflight = readdirSync(opts.slotRoot ?? reviewSlotRoot()).filter((n) => /^\d+\.d$/u.test(n)).length; } catch { inflight = 0; }
  try {
    const dir = opts.resultsDir ?? reviewResultsDir();
    for (const n of readdirSync(dir)) {
      if (!/^pr-\d+-[0-9a-f]+\.json$/u.test(n)) continue;
      const f = join(dir, n);
      if (statSync(f).mtimeMs <= sinceMs) continue;
      const text = readFileSync(f, 'utf8');
      const reviewed = (() => { try { return (JSON.parse(text) as { reviewed?: unknown }).reviewed === true; } catch { return false; } })();
      if (reviewed) done++; else if (OVERLOAD_RE.test(text)) overload++;
    }
  } catch { /* no results dir: nothing saved */ }
  return { inflight, done, overload };
}

/** The review-mix halves not blocked now · null = the decision could not be read (the review cap holds). */
export function liveReviewUnblocked(stateRoot = elanousStateRoot()): ReviewInput | null {
  try {
    const m = require('../review-mix/live.js') as typeof import('../review-mix/live.js');
    const d = m.liveReviewDecision(1, { stateRoot });
    return { unblocked: (['terra', 'claude-acp'] as const).filter((r) => !d.blocked[r]) };
  } catch { return null; }
}

/** The allocator's own rows before it measures (live tick only): a carried land row while the land tick holds its lock and wrote
 *  nothing in the last minute · one review row (waiting from the land graph's newest row · slots · saved · overload). */
export function recordAllocatorSignals(opts: { now?: Date; stateRoot?: string; busy?: boolean } = {}): string[] {
  const now = opts.now ?? new Date();
  const path = stageSignalsPath(opts.stateRoot);
  const rows = readStageSignals(path);
  const out: string[] = [];
  const policy = liveStageSlotsPolicy();
  const lastLand = stageSignals(rows, 'land').at(-1);
  if (policy.stages.land && (opts.busy ?? landTickBusy(opts.stateRoot)) && (!lastLand || now.getTime() - lastLand.at >= 60_000)) {
    const c = carriedSignalOf(rows, 'land', now, 'land tick holds the lock');
    if (c && recordStageSignal(c, { path, keepRows: policy.signalsKeepRows })) out.push(`착지 신호 이어 씀(틱 진행 중 · 대기 ${String(c.waiting)})`);
  }
  if (policy.stages.review) {
    const lastReview = stageSignals(rows, 'review').at(-1);
    const since = lastReview?.at ?? now.getTime() - policy.stages.review.signalMaxAgeMin * 60_000;
    const a = measureReviewActivity(since, { ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}), nowMs: now.getTime() });
    const landRow = [...rows].reverse().find((r) => (r as Record<string, unknown>)?.stage === 'land') as Record<string, unknown> | undefined;
    const waiting = typeof a.waiting === 'number' ? a.waiting : (typeof landRow?.reviewWaiting === 'number' ? landRow.reviewWaiting : 0);
    const prevCap = (readJson(stageSlotsSnapshotPath(opts.stateRoot)) as { stages?: { review?: { cap?: unknown } } } | null)?.stages?.review?.cap;
    const cap = typeof prevCap === 'number' ? prevCap : policy.stages.review.start;
    if (recordStageSignal(reviewSignalOf({ waiting, inflight: a.inflight, cap, done: a.done, overload: a.overload }, now), { path, keepRows: policy.signalsKeepRows }))
      out.push(`리뷰 신호(대기 ${waiting} · 진행 ${a.inflight} · 끝 ${a.done} · 과부하 ${a.overload})`);
  }
  return out;
}

export interface StageSlotsMeasure { readonly snapshot: StageSlotsSnapshot; readonly dropped: ReadonlyArray<{ host: string; why: string }>; readonly open: readonly string[]; readonly policy: StageSlotsPolicy }

/** Measure (read only): the land cap ⊕ the remote lane ⊕ the KPI from the live ledgers. */
export function measureStageSlots(opts: { now?: number; stateRoot?: string; review?: ReviewInput | null } = {}): StageSlotsMeasure {
  const now = opts.now ?? Date.now();
  const policy = liveStageSlotsPolicy();
  const land = policy.stages.land;
  const signalRows = readStageSignals(stageSignalsPath(opts.stateRoot));
  const throughput: Partial<Record<'lands_per_hour' | 'greens_per_hour', ThroughputGap>> = {};
  try {
    const t = liveThroughputTargets();
    const m = measuredThroughput(opts.stateRoot ?? elanousStateRoot(), signalRows, now);
    if (m.lands !== null) throughput.lands_per_hour = { measured: m.lands, target: t.landsPerHour };
    if (m.greens !== null) throughput.greens_per_hour = { measured: m.greens, target: t.greensPerHour };
  } catch { /* no targets file → no target link (the pressure rules alone) */ }
  const r = stageSlotsTick({ now, policy, signalRows, prev: readJson(stageSlotsSnapshotPath(opts.stateRoot)),
    hosts: land?.remoteLane ? liveLaneHosts(land.remoteLane.routePurpose) : [], ghShareLeft: land ? liveLandGhShareLeft() : null, throughput,
    review: policy.stages.review ? (opts.review === undefined ? liveReviewUnblocked(opts.stateRoot) : opts.review) : null });
  return { snapshot: r.snapshot, dropped: r.lane?.dropped ?? [], open: (r.lane?.open ?? []).map((o) => o.host), policy };
}

/** Atomic snapshot write; never throws. */
export function writeStageSlotsSnapshot(s: StageSlotsSnapshot & { stage?: string; actions?: readonly string[] }, path = stageSlotsSnapshotPath()): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
    return true;
  } catch { return false; }
}

export const laneIncidentKey = (host: string): string => `land-lane-host-dropped:${host}`;

/** One incident per dropped lane host (kit/incident · idempotent per key) · resolve the key of every host open again. */
export function raiseLaneIncidents(m: Pick<StageSlotsMeasure, 'dropped' | 'open' | 'policy'>, opts: { now?: Date; stateRoot?: string } = {}): string[] {
  const now = opts.now ?? new Date();
  const lines: string[] = [];
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(opts.stateRoot ?? elanousStateRoot(), live.msgStoreMail('GUARDIAN'));
    if (!io) return ['사건 정책 없음(kit/incident policy.yaml) — 레인 호스트 사건 미발행'];
    const severity = m.policy.stages.land?.remoteLane?.incidentSeverity;
    for (const d of m.dropped) {
      const r = k.raise(io, { key: laneIncidentKey(d.host), owner: 'GUARDIAN', ...(severity ? { severity } : {}), by: 'GUARDIAN',
        detail: `원격 착지 레인 호스트 ${d.host} 빠짐 — ${d.why} · 레인에서 닫고 착지 슬롯을 남은 호스트 여유로 줄임 (eln res host · graphs/policies/stage-slots.yaml)` }, now);
      lines.push(`사건 ${laneIncidentKey(d.host)} ${r.outcome}${r.error ? ` (${r.error})` : ''}`);
    }
    for (const h of m.open) if (k.resolve(io, laneIncidentKey(h), { by: 'GUARDIAN', why: `${h} 원격 착지 레인에 다시 열림` }, now)) lines.push(`사건 ${laneIncidentKey(h)} resolved`);
  } catch (e) { lines.push(`사건 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`); }
  return lines;
}

export const silenceIncidentKey = (stage: string): string => `stage-signal-silent:${stage}`;

/** One incident per silent wired stage (no signal row for silence.incident_after_min → the stage owner) · resolved when rows return. */
export function raiseSilenceIncidents(snapshot: StageSlotsSnapshot, opts: { now?: Date; stateRoot?: string } = {}): string[] {
  const now = opts.now ?? new Date();
  const lines: string[] = [];
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(opts.stateRoot ?? elanousStateRoot(), live.msgStoreMail('GUARDIAN'));
    if (!io) return ['사건 정책 없음(kit/incident policy.yaml) — 신호 끊김 사건 미발행'];
    for (const [stage, st] of Object.entries(snapshot.stages)) {
      const sil = (st as { silence?: StageSilence }).silence;
      if (!sil) continue;
      const key = silenceIncidentKey(stage);
      if (sil.incident) {
        const r = k.raise(io, { key, owner: sil.owner, severity: sil.severity, by: 'GUARDIAN',
          detail: `${stage} 단계 신호 끊김 ${sil.min === null ? '(행 없음)' : `${sil.min}분`} — 소비자 틱이 신호 행을 안 냄(트리거 멈춤 · 재부팅 뒤 미기동 · 틱 실패). 슬롯은 마지막 정상값/시작값으로 유지 (graphs/policies/stage-slots.yaml stages.${stage}.silence)` }, now);
        lines.push(`사건 ${key} ${r.outcome}${r.error ? ` (${r.error})` : ''}`);
      } else if (k.resolve(io, key, { by: 'GUARDIAN', why: `${stage} 신호 다시 들어옴(${sil.min}분 전)` }, now)) lines.push(`사건 ${key} resolved`);
    }
  } catch (e) { lines.push(`사건 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`); }
  return lines;
}

/** A review consumer's read (the review slot ledger): the guardian's review cap when fresh · null = keep the cap file. */
export function liveReviewSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof reviewSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    if (!policy.stages.review) return null;
    return reviewSlotsFrom(readJson(stageSlotsSnapshotPath(opts.stateRoot)), opts.now ?? Date.now(), policy.snapshotMaxAgeMin);
  } catch { return null; }
}

/** The land graph's read: the guardian's cap and ratchet host order when fresh · null = stale / absent (the caller keeps its config). */
export function liveLandSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof landSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    if (!policy.stages.land) return null;
    return landSlotsFrom(readJson(stageSlotsSnapshotPath(opts.stateRoot)), opts.now ?? Date.now(), policy.snapshotMaxAgeMin);
  } catch { return null; }
}
