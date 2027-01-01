// GUARDIAN-REVIEWS-EVERY-MACHINE-2H (CEO 12-27 01:37 «the guardian itself looks back at the whole assignment of machines, about every two hours»).
// S: the guardian measured load, memory and disk of every machine each pulse and kept the pools apart (host-pools.ts), but no step
//    asked per machine «is this role still right, what did it do, what waited meanwhile».
// C: 12-23 → 12-27 a 32-core local machine stood without implementation work for three days while about 36 spots were rented; the
//    idle-capacity step answered «restore-observation» and nothing else.
// Q: how does the guardian review all machines on its own loop, act where it is safe, and correct itself?
// A: every review_every_min the pulse reviews every active machine in the order local → spot → fixed. One row per machine: roles and
//    the reason on its registry row, the window (highest load per core, lowest free memory, from the pulse's own samples), the work it
//    finished (fleet conductor ⊕ gate desk events), what waited for lack of room (stage-slots), and one decision.
//    The guardian itself only adds or removes the tag of the implementation pool (host-registry.yaml host_pools) on a local machine
//    of the fleet that has room, whatever its other role (CEO 12-28), through writeHost. The headquarters, laptops, test machines, a
//    machine with work of its own and one with no fleet role are left alone. An idle spot is given back by the spot graph's own idle rule (guardian-spot-workers · fleet.idle_min): the row
//    names it, and a spot still idle at the next review becomes a card. An idle fixed machine is a card to OP — never a stop.
//    The next review measures each earlier act: checks on that machine waiting longer than the line → the tag is taken back, the row
//    says «undone: checks slower» with both numbers, and the same act is held for hold_after_undo_min.
// 세 얼굴: 관측 = loop-agents/guardian/state.json `machineReview` (rows · pending acts · holds · waiting) ⊕ the registry audit row of each
//          act · 판단 근거 = graphs/policies/guardian-idle-capacity.yaml review_* ⊕ host_pools · 수복과 인계 = tag write with its undo ·
//          the next review undoes what made checks slower · everything else is one card to OP.
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { readDiskLooks, shortOfDisk } from './disk-look.js';
import { hostCostClass } from '../kit/resource-facts/cost-class.js';
import { loadHostTagSchema, type HostTagSchema } from '../kit/resource-facts/host-tags.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { opsNumber, policiesDir } from '../kit/ops-values/reader.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { liveRegistryFacts, writeHost, type HostRow, type HostWrite, type HostWritePlan } from '../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';

/** One pulse's host observation. A missing or unreachable sample is not evidence of idleness. */
export interface ReviewSample {
  readonly at: string;
  readonly load1: number | null;
  readonly ncpu: number | null;
  readonly memAvailGb: number | null;
  readonly reachable: boolean;
}

export interface ReviewWindow {
  readonly measured: boolean;
  readonly idle: boolean | null;
  readonly maxLoadPerCore: number | null;
  readonly minFreeMemoryGb: number | null;
  readonly samples: number;
  readonly why: string;
}

/**
 * Summarize observations spanning a complete review window. Samples must cover both ends, with no gap longer than maxGapMin:
 * the current pulse alone cannot establish that a machine was idle for two hours.
 */
export function measureReviewWindow(samples: readonly ReviewSample[], now: Date, windowMin: number, maxGapMin: number, idleRatio: number): ReviewWindow {
  const end = now.getTime(), start = end - windowMin * 60_000, gap = maxGapMin * 60_000;
  const unknown = (why: string, count = 0): ReviewWindow => ({ measured: false, idle: null, maxLoadPerCore: null, minFreeMemoryGb: null, samples: count, why });
  if (![end, windowMin, maxGapMin, idleRatio].every(Number.isFinite) || windowMin <= 0 || maxGapMin <= 0 || idleRatio < 0) return unknown('invalid window policy');
  const ordered = samples.map(s => ({ s, t: Date.parse(s.at) })).filter(x => Number.isFinite(x.t) && x.t <= end).sort((a, b) => a.t - b.t);
  const before = ordered.filter(x => x.t <= start).at(-1);
  const window = [...(before ? [before] : []), ...ordered.filter(x => x.t > start)];
  if (!before || !window.length || start - before.t > gap || end - window[window.length - 1]!.t > gap || window.some((x, i) => i > 0 && x.t - window[i - 1]!.t > gap)) return unknown('incomplete observation window', window.length);
  const valid = window.every(({ s }) => s.reachable && typeof s.load1 === 'number' && Number.isFinite(s.load1) && s.load1 >= 0 && typeof s.ncpu === 'number' && Number.isFinite(s.ncpu) && s.ncpu > 0 && typeof s.memAvailGb === 'number' && Number.isFinite(s.memAvailGb) && s.memAvailGb >= 0);
  if (!valid) return unknown('unreachable or invalid host observation', window.length);
  const maxLoadPerCore = Math.max(...window.map(({ s }) => s.load1! / s.ncpu!));
  return { measured: true, idle: maxLoadPerCore <= idleRatio, maxLoadPerCore: Math.round(maxLoadPerCore * 1000) / 1000, minFreeMemoryGb: Math.min(...window.map(({ s }) => s.memAvailGb!)), samples: window.length, why: 'complete observation window' };
}

/** Existing conductor and gate-desk events relevant to a host review window. */
export type HostWorkEvent = { at?: string; ts?: string; kind?: string; ev?: string; host?: string; batch?: string; key?: string };
export type HostWorkSummary = { placed: number; finished: number | null; gateFinished: number; conductorFinished: number };

/**
 * Attribute completions without assuming a missing host means zero work. Gate completions often omit the host: they are matched to
 * their launch by key, conductor harvests to their placement by batch. `finished` stays null when no completion could be attributed.
 */
export function summarizeHostWork(events: readonly HostWorkEvent[], hosts: readonly string[], start: Date, end: Date): Record<string, HostWorkSummary> {
  const from = +start, until = +end;
  const result: Record<string, HostWorkSummary> = Object.fromEntries(hosts.map(h => [h, { placed: 0, finished: null, gateFinished: 0, conductorFinished: 0 }]));
  if (!Number.isFinite(from) || !Number.isFinite(until) || from > until) return result;
  const ordered = events.map(e => ({ e, t: Date.parse(e.at ?? e.ts ?? '') })).filter(x => Number.isFinite(x.t) && x.t <= until).sort((a, b) => a.t - b.t);
  const batches = new Map<string, string>(), jobs = new Map<string, string>();
  const completions = new Set<string>();
  for (const { e, t } of ordered) {
    if (e.kind === 'placed' && e.batch && e.host) batches.set(e.batch, e.host);
    if (e.ev === 'launched' && e.key && e.host) jobs.set(e.key, e.host);
    const host = e.host ?? (e.ev ? (e.key ? jobs.get(e.key) : undefined) : (e.batch ? batches.get(e.batch) : undefined));
    const row = host ? result[host] : undefined;
    if (!row || t < from) continue;
    if ((e.kind === 'placed' && !e.ev) || e.ev === 'launched') row.placed++;
    const gate = e.ev === 'done', conductor = !e.ev && e.kind === 'batch-harvested';
    if (!gate && !conductor) continue;
    const id = gate ? e.key : e.batch;
    const dedupe = id ? `${gate ? 'gate' : 'conductor'}:${id}` : null;
    if (dedupe && completions.has(dedupe)) continue;
    if (dedupe) completions.add(dedupe);
    if (gate) row.gateFinished++; else row.conductorFinished++;
    row.finished = row.gateFinished + row.conductorFinished;
  }
  return result;
}

/** Median minutes between «submitted» and «launched» of the check jobs launched on each host inside the window. */
export function checkWaitByHost(events: readonly HostWorkEvent[], start: Date, end: Date): Map<string, number> {
  const submitted = new Map<string, number>(), waits = new Map<string, number[]>();
  const ordered = events.filter(e => e.ev).map(e => ({ e, t: Date.parse(e.at ?? '') })).filter(x => Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
  for (const { e, t } of ordered) {
    if (e.ev === 'submitted' && e.key) submitted.set(e.key, t);
    if (e.ev !== 'launched' || !e.key || !e.host || !/check|test|pregate|gate/iu.test(e.kind ?? '')) continue;
    const asked = submitted.get(e.key);
    if (asked !== undefined && t >= +start && t <= +end && t >= asked) waits.set(e.host, [...(waits.get(e.host) ?? []), (t - asked) / 60_000]);
  }
  return new Map([...waits].map(([host, w]) => { const s = [...w].sort((a, b) => a - b), mid = Math.floor(s.length / 2); return [host, Math.round((s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2) * 100) / 100]; }));
}

/** An act stays pending until a later review can measure the same check wait. */
export interface RoleReviewAct { host: string; tag: string; at: string; baselineWaitMin: number | null; reason: string; undo: string }
export type MachineDecision = 'keep' | 'add role' | 'remove role' | 'give back' | 'replace' | 'unmeasured';
export interface MachineReviewRow {
  host: string;
  /** local · spot · fixed (cost class 0 · 1 · 2) — the order of the rows. */
  cost: 'local' | 'spot' | 'fixed';
  roles: readonly string[];
  registryReason: string | null;
  window: ReviewWindow;
  work: { placed: number; finished: number | null };
  checkWaitMin: number | null;
  decision: MachineDecision;
  reason: string;
  undo?: string;
  result?: string;
  /** Only on a server under its disk line: what the last reading of its disk says (disk-look.ts). */
  disk?: string;
}
/** Stage → what stood in its queue and how much room it had at the review (stage-slots). */
export type WaitingSummary = Record<string, { queueDepth: number | null; room: number | null }>;
export interface MachineReviewState {
  at: string | null;
  pending: RoleReviewAct[];
  holds: Record<string, string>;
  /** spot host → the review time at which it was first seen idle for a whole window */
  idleSpots: Record<string, string>;
  /** host → when its last card went out (one card per host per review_card_every_min) */
  carded: Record<string, string>;
  waiting: WaitingSummary;
  rows: MachineReviewRow[];
}
export interface MachineReviewInput {
  host: HostFact;
  samples: readonly ReviewSample[];
  work: { placed: number; finished: number | null };
  /** false = the event files could not be read: «no work» is unknown, not zero. */
  workMeasured?: boolean;
  registryReason: string | null;
  checkWaitMin: number | null;
  /** Why this machine never gets implementation work, however idle it is. */
  keepOut?: string | null;
}
export interface MachineReviewPolicy { reviewEveryMin: number; maxGapMin: number; idleRatio: number; checkWaitRiseMaxMin: number; holdAfterUndoMin: number; cardEveryMin: number }
export interface MachineReviewPorts {
  /** Reads the registry again immediately before any act · null = the machine left during the review. */
  current(host: string): HostFact | null;
  /** One tag write by the guardian, guarded under the registry lock against a row that changed meanwhile. `holdMin` (an undo) is
   *  written on the row as well, so the pool rule does not lend the same tag again inside the hold. */
  role(host: HostFact, tag: string, add: boolean, reason: string, holdMin?: number): boolean;
  card(host: HostFact, row: MachineReviewRow): boolean;
}

export const emptyMachineReview = (): MachineReviewState => ({ at: null, pending: [], holds: {}, idleSpots: {}, carded: {}, waiting: {}, rows: [] });
const costName = (h: HostFact): MachineReviewRow['cost'] => (['local', 'spot', 'fixed'] as const)[hostCostClass(h)];
const worked = (w: { placed: number; finished: number | null }): boolean => w.placed > 0 || (w.finished !== null && w.finished > 0);

/**
 * Review every machine once per window. This function has no buy, no stop and no arbitrary-role operation: its only write port is
 * the tag of the implementation pool. The caller keeps the returned state in the guardian's state file.
 */
export function reviewMachines(now: Date, previous: MachineReviewState, input: readonly MachineReviewInput[], schema: HostTagSchema,
  waiting: WaitingSummary, policy: MachineReviewPolicy, ports: MachineReviewPorts): { ran: boolean; state: MachineReviewState } {
  const ms = +now, prior = previous.at ? Date.parse(previous.at) : NaN;
  if (!Number.isFinite(ms) || ![policy.reviewEveryMin, policy.maxGapMin, policy.idleRatio, policy.checkWaitRiseMaxMin, policy.holdAfterUndoMin].every(Number.isFinite)
    || policy.reviewEveryMin <= 0 || policy.maxGapMin <= 0 || policy.idleRatio < 0 || policy.checkWaitRiseMaxMin < 0 || policy.holdAfterUndoMin < 0 || !(policy.cardEveryMin >= 0)) throw new Error('invalid machine review policy');
  if (Number.isFinite(prior) && (ms < prior || ms - prior < policy.reviewEveryMin * 60_000)) return { ran: false, state: previous };
  const pool = schema.hostPools?.find(p => p.id === 'implementation'), tag = pool?.tag;
  const role = tag?.startsWith('role:') ? tag.slice(5) : null;
  const has = (h: HostFact): boolean => !!role && ((h.roles as readonly string[] | undefined)?.includes(role) || !!h.tags?.includes(tag!));
  const pending = [...(previous.pending ?? [])], holds = { ...(previous.holds ?? {}) }, idleSpots: Record<string, string> = {}, rows: MachineReviewRow[] = [];
  const carded = { ...(previous.carded ?? {}) };
  // One card per machine per cardEveryMin: an idle machine a person has not decided on yet is not mailed every window.
  const card = (h: HostFact, row: MachineReviewRow): string => {
    const lastCard = Date.parse(carded[h.host] ?? '');
    if (Number.isFinite(lastCard) && ms - lastCard < policy.cardEveryMin * 60_000) return `card already sent ${carded[h.host]}`;
    if (!ports.card(h, row)) return 'card refused';
    carded[h.host] = now.toISOString(); return 'card sent';
  };
  const ordered = [...input].sort((a, b) => hostCostClass(a.host) - hostCostClass(b.host) || a.host.host.localeCompare(b.host.host));
  for (const item of ordered) {
    const h = item.host;
    const window = measureReviewWindow(item.samples, now, policy.reviewEveryMin, policy.maxGapMin, policy.idleRatio);
    const row: MachineReviewRow = { host: h.host, cost: costName(h), roles: h.roles ?? [], registryReason: item.registryReason, window,
      work: { placed: item.work.placed, finished: item.work.finished }, checkWaitMin: item.checkWaitMin, decision: 'keep', reason: 'role remains appropriate' };
    rows.push(row);
    try {
      const live = ports.current(h.host);
      const act = pending.find(a => a.host === h.host);
      if (!live || live.state === 'retired' || live.state === 'removed') {
        row.decision = 'unmeasured'; row.reason = 'machine left the registry during the review';
        if (act) pending.splice(pending.indexOf(act), 1);
        continue;
      }
      if (live.registryHealth === 'down' || !window.measured) { row.decision = 'unmeasured'; row.reason = `unmeasured: ${live.registryHealth === 'down' ? 'machine is down' : window.why}`; continue; }
      const wait = item.checkWaitMin;
      const measuredWait = typeof wait === 'number' && Number.isFinite(wait) && wait >= 0;
      if (act) {
        // No check ran there in the window: nothing waited on this machine, so nothing got slower.
        const before = act.baselineWaitMin ?? 0, after = measuredWait ? wait! : 0;
        const detail = `check wait before=${before} min, after=${measuredWait ? after : 'no check launched'} min, allowed rise=${policy.checkWaitRiseMaxMin} min`;
        if (after - before > policy.checkWaitRiseMaxMin) {
          row.decision = 'remove role'; row.reason = `undone: checks slower; ${detail}`; row.undo = `add ${act.tag} after ${policy.holdAfterUndoMin} min hold`;
          // Only the exact pool tag that was recorded is taken back, and only while the machine still carries it.
          if (act.tag !== tag || !has(live)) { row.result = 'nothing to undo: the tag is no longer on the row'; pending.splice(pending.indexOf(act), 1); continue; }
          if (ports.role(live, act.tag, false, `machine-review: ${row.reason}; undo: ${row.undo}`, policy.holdAfterUndoMin)) {
            row.result = 'applied'; holds[`${h.host}:${act.tag}`] = new Date(ms + policy.holdAfterUndoMin * 60_000).toISOString(); pending.splice(pending.indexOf(act), 1);
          } else row.result = 'refused';
        } else { row.reason = `kept: the role added at ${act.at} did not slow checks; ${detail}; work placed=${item.work.placed} finished=${item.work.finished ?? 'unmeasured'}`; pending.splice(pending.indexOf(act), 1); }
        continue;
      }
      // A local machine need not stand still to have room: it may work on implementation up to the load at which that pool takes a machine back.
      const spare = row.cost === 'local' && !!pool && window.maxLoadPerCore !== null && window.maxLoadPerCore <= pool.returnLoad;
      if (!window.idle && !spare) continue;
      // Without readable event files nobody knows whether a paid machine worked: no give-back and no card on that ground.
      if (row.cost !== 'local' && item.workMeasured === false) { row.decision = 'unmeasured'; row.reason = 'work unmeasured: the event files could not be read'; continue; }
      if (row.cost === 'spot') {
        if (worked(item.work)) continue;
        const since = previous.idleSpots?.[h.host];
        idleSpots[h.host] = since ?? now.toISOString();
        row.decision = 'give back'; row.undo = 'the spot graph buys again when servable demand returns';
        row.reason = `idle spot for ${policy.reviewEveryMin} min (load/core max=${window.maxLoadPerCore}, no work placed or finished); the spot graph's idle rule gives it back`;
        // Idle at two reviews in a row: the idle rule did not take it. One card with the numbers, never a retire from here.
        row.result = since ? `still idle since ${since}: ${card(live, row)}` : 'left to the spot idle rule';
        continue;
      }
      if (row.cost === 'fixed') {
        if (worked(item.work)) continue;
        row.decision = 'replace'; row.reason = `idle fixed machine for ${policy.reviewEveryMin} min (load/core max=${window.maxLoadPerCore}); a person decides, no stop and no purchase`;
        row.result = card(live, row); continue;
      }
      // CEO 12-28: an idle server gets implementation, and the local ones are used to the most. Every local machine of the fleet takes it, whatever
      // its other role. Left out: the headquarters, a machine without any fleet role, and the ones named in `keepOut` (laptops and test machines).
      if (!role || !tag || h.hq || has(live)) continue;
      if (item.keepOut) { row.reason = `left alone: ${item.keepOut}`; continue; }
      if (!(live.roles ?? []).length && !live.tags?.some(t => t.startsWith('role:'))) { row.reason = 'no fleet role on this machine: left alone'; continue; }
      if ((live.registryHealth ?? 'ready') !== 'ready') { row.reason = `left alone: the machine is ${live.registryHealth}, not ready`; continue; }
      row.decision = 'add role';
      row.reason = `spare room for ${policy.reviewEveryMin} min: load/core max=${window.maxLoadPerCore}, free GB min=${window.minFreeMemoryGb}, work placed=${item.work.placed} finished=${item.work.finished ?? 'unmeasured'}; roles ${[...(live.roles ?? [])].join(',') || '-'} have no ${role}`;
      row.undo = `remove ${tag}`;
      const held = Date.parse(holds[`${h.host}:${tag}`] ?? '');
      if (Number.isFinite(held) && ms < held) { row.result = `held after undo until ${holds[`${h.host}:${tag}`]}`; continue; }
      if (ports.role(live, tag, true, `machine-review: ${row.reason}; undo: ${row.undo}`)) {
        row.result = 'applied'; pending.push({ host: h.host, tag, at: now.toISOString(), baselineWaitMin: measuredWait ? wait! : null, reason: row.reason, undo: row.undo });
      } else { row.decision = 'unmeasured'; row.result = 'refused'; row.reason = `the row changed or the machine left before the write (wanted: add ${tag})`; delete row.undo; }
    } catch (e) { row.decision = 'unmeasured'; row.reason = `review failed: ${String(e).slice(0, 200)}`; }
  }
  for (const key of Object.keys(holds)) if (!(Date.parse(holds[key]!) > ms)) delete holds[key];
  for (const host of Object.keys(carded)) if (!(ms - Date.parse(carded[host]!) < policy.cardEveryMin * 60_000)) delete carded[host];
  return { ran: true, state: { at: now.toISOString(), pending, holds, idleSpots, carded, waiting, rows } };
}

// ── live ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type ProbeLike = { readonly host: string; readonly reachable: boolean; readonly load1: number | null; readonly ncpu: number | null; readonly memAvailGb?: number | null };
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const EVENT_MARKS = ['"ev":"launched"', '"ev":"done"', '"ev":"submitted"', '"kind":"placed"', '"kind":"batch-harvested"'];

/** The last `maxBytes` of an event file, parsed · only the event kinds the review reads · never the whole file (it is hundreds of MB). */
export function tailEvents(path: string, maxBytes: number): HostWorkEvent[] | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size, from = Math.max(0, size - Math.max(0, Math.floor(maxBytes)));
    const buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    const lines = buf.toString('utf8').split('\n');
    if (from > 0) lines.shift();   // a cut line
    const out: HostWorkEvent[] = [];
    for (const line of lines) {
      if (!line || !EVENT_MARKS.some(m => line.includes(m))) continue;
      try { const e = JSON.parse(line) as HostWorkEvent; out.push({ at: e.at, ts: e.ts, kind: e.kind, ev: e.ev, host: e.host, batch: e.batch, key: e.key }); } catch { /* a torn line */ }
    }
    return out;
  } catch { return null; }
  finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
}

export function machineReviewPolicy(root: string): MachineReviewPolicy & { eventsTailMb: number } {
  const n = (key: string) => opsNumber(`guardian-idle-capacity.yaml#${key}`, root);
  return { reviewEveryMin: n('review_every_min'), maxGapMin: n('review_sample_gap_max_min'), idleRatio: n('idle_ratio'), checkWaitRiseMaxMin: n('review_check_wait_rise_max_min'),
    holdAfterUndoMin: n('hold_after_undo_min'), cardEveryMin: n('review_card_every_min'), eventsTailMb: n('review_events_tail_mb') };
}

export interface MachineReviewDeps {
  readonly facts?: () => HostFact[];
  readonly write?: (w: HostWrite, guard: (row: HostRow | null) => boolean) => HostWritePlan;
  readonly events?: () => HostWorkEvent[];
  readonly waiting?: () => WaitingSummary;
  readonly post?: (key: string, to: string, body: string) => number | null;
  readonly schema?: HostTagSchema;
  /** The machines the ledger keeps for tests or only to look at (with the machine that carries them). */
  readonly testMachines?: () => readonly { readonly id: string; readonly carrier?: string }[];
  /** Starts the reading of the disks of the servers that are short; it is not waited for, so the next review shows it. */
  readonly lookAtDisks?: (hosts: readonly HostFact[]) => unknown;
}

function liveWaiting(root: string): WaitingSummary {
  try {
    const doc = JSON.parse(readFileSync(join(root, 'loop-agents/guardian/stage-slots.json'), 'utf8')) as { stages?: Record<string, { queueDepth?: unknown; room?: unknown }> };
    const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
    return Object.fromEntries(Object.entries(doc.stages ?? {}).map(([stage, s]) => [stage, { queueDepth: num(s.queueDepth), room: num(s.room) }]));
  } catch { return {}; }
}

/** Laptops, test machines, Windows machines and machines with a role of their own (guardian-idle-capacity.yaml `review_never_lent_roles`) are not
 *  lent. When the list of test machines cannot be read, no machine is lent: a person's laptop could be among them. */
function keptOut(root: string, deps: MachineReviewDeps): (h: HostFact) => string | null {
  const own = (parse(readFileSync(join(policiesDir(), 'guardian-idle-capacity.yaml'), 'utf8')) as { review_never_lent_roles?: unknown }).review_never_lent_roles;
  if (!Array.isArray(own) || !own.every(r => typeof r === 'string')) throw new Error('guardian-idle-capacity.yaml: review_never_lent_roles must be a list of roles');
  let test: Set<string> | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rows = (deps.testMachines ?? (() => (require('../kit/test-machines/index.js') as typeof import('../kit/test-machines/index.js')).openTestMachines({ root }).list()))();
    test = new Set(rows.flatMap(r => [r.id, ...(r.carrier ? [r.carrier] : [])]));
  } catch (e) { debug.log('guardian.machine-review', 'test machines not readable', { error: String(e) }); }
  return h => {
    if (!test) return 'the list of test machines could not be read';
    if (test.has(h.host)) return 'a laptop or test machine';
    if (h.tags?.some(t => t === 'os:windows' || t === 'platform:windows')) return 'a Windows machine';
    const role = own.find(r => (h.roles as readonly string[] | undefined)?.includes(r) || h.tags?.includes(`role:${r}`));
    return role ? `it is the ${role} machine` : null;
  };
}

/** The guardian pulse's step: keep this pulse's samples, and once per window review every machine. The record is a section of the guardian's own state file. */
export function runMachineReview(root: string, now: Date, probes: readonly ProbeLike[], deps: MachineReviewDeps = {}): { ran: boolean; state: MachineReviewState } {
  const policy = machineReviewPolicy(root);
  const mem = fileAgentMemory(root, 'guardian', 'OP');
  const state = mem.readState() as ReturnType<typeof mem.readState> & { machineReview?: MachineReviewState; machineReviewSamples?: Record<string, ReviewSample[]> };
  const previous = { ...emptyMachineReview(), ...(state.machineReview ?? {}) };
  const samples = state.machineReviewSamples ?? {};
  const cutoff = +now - (policy.reviewEveryMin + policy.maxGapMin) * 60_000;
  const seen = new Set(probes.map(p => p.host));
  for (const p of probes) {
    samples[p.host] = [...(samples[p.host] ?? []).filter(s => Date.parse(s.at) >= cutoff && Date.parse(s.at) < +now), { at: now.toISOString(), reachable: p.reachable, load1: p.load1, ncpu: p.ncpu, memAvailGb: p.memAvailGb ?? null }];
  }
  for (const host of Object.keys(samples)) if (!seen.has(host) && !samples[host]!.some(s => Date.parse(s.at) >= cutoff)) delete samples[host];
  const last = previous.at ? Date.parse(previous.at) : NaN;
  if (Number.isFinite(last) && (+now < last || +now - last < policy.reviewEveryMin * 60_000)) {
    state.machineReviewSamples = samples; mem.writeState(state);
    return { ran: false, state: previous };
  }
  const facts = deps.facts ?? (() => liveRegistryFacts(now).active);
  const active = facts().filter(h => (h.state ?? 'active') === 'active');
  const start = new Date(+now - policy.reviewEveryMin * 60_000);
  const tail = policy.eventsTailMb * 2 ** 20;
  const tails = deps.events ? null : [tailEvents(join(root, 'loop-agents/fleet-conductor/events.jsonl'), tail), tailEvents(join(root, 'gate-desk/events.jsonl'), tail)];
  const workMeasured = !tails || tails.every(t => t !== null);
  const events = deps.events ? deps.events() : tails!.flatMap(t => t ?? []);
  const work = summarizeHostWork(events, active.map(h => h.host), start, now);
  const waits = checkWaitByHost(events, start, now);
  const schema = deps.schema ?? loadHostTagSchema();
  const by = schema.guardianWriters[0] ?? 'GUARDIAN';
  const write = deps.write ?? ((w: HostWrite, guard: (row: HostRow | null) => boolean) => writeHost(w, { now, schema, ledgerPath: resourceLedgerPath(root), guard: row => guard(row) }));
  const keepOut = keptOut(root, deps);
  const input = active.map(h => ({ host: h, keepOut: keepOut(h), samples: samples[h.host] ?? [], work: work[h.host]!, workMeasured, registryReason: h.note ?? null, checkWaitMin: waits.get(h.host) ?? null }));
  let again: Map<string, HostFact> | null = null;
  const reviewed = reviewMachines(now, previous, input, schema, deps.waiting ? deps.waiting() : liveWaiting(root), policy, {
    // One second read of the registry, taken when the first row is judged: a machine that left meanwhile is not in it. The tag write
    // itself is guarded again under the ledger lock.
    current: host => (again ??= new Map(facts().map(h => [h.host, h]))).get(host) ?? null,
    role: (h, tag, add, reason, holdMin) => {
      const role = tag.slice(5), before = [...((h.roles ?? []) as readonly string[])];
      const roles = add ? [...new Set([...before, role])].sort() : before.filter(r => r !== role);
      // The row must still be the one the review read: registered, active, and with the same tag state as planned.
      const guard = (row: HostRow | null): boolean => !!row?.registered && row.state === 'active' && (row.tags.includes(tag) || !!row.roles?.includes(role)) !== add;
      // An undo also leaves the loan record the pool rule reads (host-pools.ts `poolLoans`: removed now, wait holdMin before a return).
      const loans = holdMin && !add ? { poolLoans: { ...(isRecord(h.guardian?.poolLoans) ? h.guardian!.poolLoans as Record<string, unknown> : {}), [tag]: { removedAt: now.toISOString(), waitMin: holdMin, reason: reason.slice(0, 200) } } } : {};
      return write({ op: 'tag', host: h.host, by, reason, ...(add ? { addTags: [tag] } : { removeTags: [tag] }), ...(before.length ? { roles } : {}), ...loans } as HostWrite, guard).result === 'applied';
    },
    card: (h, row) => (deps.post ?? (() => null))(`guardian-machine-review:${h.host}:${now.toISOString().slice(0, 13)}`, 'OP',
      `[수호자 · 기계 회고] ${h.host} (${row.cost}) — ${row.decision}: ${row.reason} · 일 placed=${row.work.placed} finished=${row.work.finished ?? '미측정'} · 사람 결정: 유지 / 교체 / 반납`) !== null,
  });
  try {
    const looks = readDiskLooks(root)?.hosts ?? {}, short = new Set(shortOfDisk(root, now, active));
    for (const row of reviewed.state.rows) if (short.has(row.host)) row.disk = looks[row.host] ? `${looks[row.host]!.said} (read ${looks[row.host]!.at})` : 'under its disk line, not read yet';
    if (short.size) deps.lookAtDisks?.(active);
  } catch (e) { debug.log('guardian.disk-look', 'failed', { error: String(e) }); }
  const fresh = mem.readState() as typeof state;
  fresh.machineReview = reviewed.state; fresh.machineReviewSamples = samples; mem.writeState(fresh);
  return reviewed;
}
