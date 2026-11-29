// STAGE-SLOTS-BY-PRESSURE — the live deps of the stage slot allocator (kit/stage-slots/index.ts).
// Reads: the policy (graphs/policies/stage-slots.yaml) · the consumers' signal rows ({stateRoot}/loop-agents/guardian/
// stage-signals.jsonl) · the world registry (kit/resource-facts) · the RES host-slot ledger (slot-capacity-policy · active
// leases) · the gh-governor ledger (the land graph lane's hourly GraphQL use) · the previous snapshot.
// Writes: the snapshot ({stateRoot}/loop-agents/guardian/stage-slots.json = the graph's goal) · one incident per dropped lane host.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { eligibility, PURPOSE_ROLE, isRoutePurpose, resourceFacts } from '../resource-facts/index.js';
import { landSlotsFrom, parseStageSlotsPolicy, stageSlotsTick, type LaneHost, type StageSlotsPolicy, type StageSlotsSnapshot } from './index.js';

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

export interface StageSlotsMeasure { readonly snapshot: StageSlotsSnapshot; readonly dropped: ReadonlyArray<{ host: string; why: string }>; readonly open: readonly string[]; readonly policy: StageSlotsPolicy }

/** Measure (read only): the land cap ⊕ the remote lane ⊕ the KPI from the live ledgers. */
export function measureStageSlots(opts: { now?: number; stateRoot?: string } = {}): StageSlotsMeasure {
  const now = opts.now ?? Date.now();
  const policy = liveStageSlotsPolicy();
  const land = policy.stages.land;
  const r = stageSlotsTick({ now, policy, signalRows: readStageSignals(stageSignalsPath(opts.stateRoot)), prev: readJson(stageSlotsSnapshotPath(opts.stateRoot)),
    hosts: land ? liveLaneHosts(land.remoteLane.routePurpose) : [], ghShareLeft: land ? liveLandGhShareLeft() : null });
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
    const severity = m.policy.stages.land?.remoteLane.incidentSeverity;
    for (const d of m.dropped) {
      const r = k.raise(io, { key: laneIncidentKey(d.host), owner: 'GUARDIAN', ...(severity ? { severity } : {}), by: 'GUARDIAN',
        detail: `원격 착지 레인 호스트 ${d.host} 빠짐 — ${d.why} · 레인에서 닫고 착지 슬롯을 남은 호스트 여유로 줄임 (eln res host · graphs/policies/stage-slots.yaml)` }, now);
      lines.push(`사건 ${laneIncidentKey(d.host)} ${r.outcome}${r.error ? ` (${r.error})` : ''}`);
    }
    for (const h of m.open) if (k.resolve(io, laneIncidentKey(h), { by: 'GUARDIAN', why: `${h} 원격 착지 레인에 다시 열림` }, now)) lines.push(`사건 ${laneIncidentKey(h)} resolved`);
  } catch (e) { lines.push(`사건 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`); }
  return lines;
}

/** The land graph's read: the guardian's cap and ratchet host order when fresh · null = stale / absent (the caller keeps its config). */
export function liveLandSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof landSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    if (!policy.stages.land) return null;
    return landSlotsFrom(readJson(stageSlotsSnapshotPath(opts.stateRoot)), opts.now ?? Date.now(), policy.snapshotMaxAgeMin);
  } catch { return null; }
}
