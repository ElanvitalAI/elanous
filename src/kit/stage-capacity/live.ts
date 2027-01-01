// kit/stage-capacity/live — the readings of the stage table from 1st-class ledgers (⛔ logs.db) and the desired row it writes.
// Sources (all under <stateRoot>): gate-desk/events.jsonl (pregate submitted · done rc) · stage-ledger/review.jsonl (requested · assigned ·
// result) · land-graph/train.jsonl (take · landed) · fed-state/snapshots/situation.json (readyCells) ⊕ latest.json (hands) · the doctor's
// own readings (idle-with-work · pregate wait/room · lands/h · train queue · refusal classes) handed in as `base`.
// A tail that does not reach back over a window is «unmeasured» for that window (null), never a short count.
// Output: <stateRoot>/stage-capacity/desired.jsonl (one row per tick) ⊕ latest.json (the row ⊕ the `met` map the Rx verify probes read).
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { stageMeterLogPath } from '../stage-meter/paths.js';
import { join, resolve } from 'node:path';
import { fedStatePath, type Fact } from '../../fed-state/ledger.js';
import { agentHome } from '../../loop-agent/memory.js';
import { handWorkEvents } from '../../fed-state/work-event.js';
import { withOpsValues } from '../ops-values/reader.js';
import { projectRail, readRailRows, loadRailPolicy } from '../stage-ledger/rail.js';
import { createdPrs, endedPrs, mainLandedPrs, mainLands, type OpenHead, type OutputIo } from './output.js';
import { parse } from 'yaml';
import { gatherCauses } from './causes.js';
import { foldStageTable, metMap, parseStageCapacityPolicy, type StageCapacityPolicy, type StageReadings, type StageTable } from './index.js';

const MIN = 60_000; // not-policy: unit conversion
const HOUR = 60 * MIN; // not-policy: «per hour» = 60 min

export const stageCapacityPolicyPath = (root = resolve(import.meta.dir, '../../..')) => join(root, 'graphs', 'policies', 'stage-capacity.yaml');
export const stageCapacityHome = (stateRoot: string) => join(stateRoot, 'stage-capacity');

// Reuse the parsed RNR only while the actual file contents are unchanged.
let liaisonRnrCache: { source: string; owners: Map<string, string> } | undefined;

/** liaison-map rnr A of a domain (one address) · null otherwise. */
export function liaisonOwner(domain: string): string | null {
  const { LIAISON_MAP_PATH } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const { parseRnr } = require('../liaison/rnr.js') as typeof import('../liaison/rnr.js');
  try {
    const source = readFileSync(LIAISON_MAP_PATH, 'utf8');
    if (liaisonRnrCache?.source !== source) {
      const map = parse(source);
      if (map?.schema !== 'liaison-map/1') return null;
      const errors: string[] = [];
      const rnr = parseRnr(map.rnr, errors);
      if (errors.length) return null;
      const owners = new Map<string, string>();
      for (const [key, value] of rnr.domains) {
        if (Array.isArray(value.A) && value.A.length === 1) owners.set(key, String(value.A[0]).toUpperCase());
      }
      liaisonRnrCache = { source, owners };
    }
    return liaisonRnrCache.owners.get(domain) ?? null;
  } catch { return null; }
}

export function loadStageCapacity(path = stageCapacityPolicyPath(), ownerOf = liaisonOwner, stateRoot?: string): StageCapacityPolicy {
  const r = parseStageCapacityPolicy(withOpsValues('stage-capacity.yaml', parse(readFileSync(path, 'utf8')), { stateRoot }), ownerOf);
  if (!r.policy) throw new Error(`stage-capacity.yaml refused: ${r.errors.join(' · ')}`);
  return r.policy;
}

/** The lever rules (stage-capacity.yaml levers) — refused when absent (no invented default). */
export function loadStageCapacityLevers(path = stageCapacityPolicyPath()): { idleClaimMaxPerPull: number; reviewRefireMaxPerPull: number } {
  const l = (withOpsValues('stage-capacity.yaml', parse(readFileSync(path, 'utf8'))) as { levers?: Record<string, unknown> }).levers ?? {};   // CAPACITY-OPS-VALUES overlay
  const int = (k: string) => { const v = l[k]; if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`stage-capacity.yaml levers.${k}: a positive integer`); return v; };
  return { idleClaimMaxPerPull: int('idle_claim_max_per_pull'), reviewRefireMaxPerPull: int('review_refire_max_per_pull') };
}

/** Tail rows of a jsonl and whether the tail reaches back to `sinceMs` (the whole ledger, or its first row is at/before it). The tail grows up to
 *  `bytes` until it does, so a ledger that got busier costs a longer read and not a lost number. `keep` drops lines unparsed. */
export function tailSince(path: string, bytes: number, sinceMs: number, keep: (line: string) => boolean = () => true): { rows: Record<string, unknown>[]; covers: boolean; complete: boolean } | null {
  if (!existsSync(path)) return null;
  const size = statSync(path).size;
  const read = (span: number) => {
    const start = Math.max(0, size - span), fd = openSync(path, 'r');
    try { const buf = Buffer.alloc(size - start); readSync(fd, buf, 0, buf.length, start); return { start, text: buf.toString('utf8') }; } finally { closeSync(fd); }
  };
  const row = (l: string): Record<string, unknown>[] => { if (!l.trim()) return []; try { const v = JSON.parse(l) as unknown; return v && typeof v === 'object' ? [v as Record<string, unknown>] : []; } catch { return []; /* a torn line */ } };
  for (let span = Math.min(bytes, 8_000_000); ; span = Math.min(bytes, span * 3)) { // not-policy: first read; the cap is `bytes`
    const { start, text } = read(span);
    const lines = text.split('\n'); if (start > 0) lines.shift();
    let first = NaN;
    for (const l of lines) { const r = row(l)[0]; if (r) { first = Date.parse(String(r.at ?? r.ts ?? '')); break; } }
    const complete = start === 0 && !existsSync(`${path}.1`);
    const covers = complete || (Number.isFinite(first) && first <= sinceMs);
    if (covers || start === 0 || span >= bytes) return { rows: lines.flatMap(l => keep(l) ? row(l) : []), covers, complete };
  }
}
const atOf = (r: Record<string, unknown>) => Date.parse(String(r.at ?? ''));

/** What the doctor already measured this tick (handed in · null = unmeasured). */
export interface DoctorBase {
  readonly output?: OutputIo;
  readonly idleWithWork: number | null; readonly idleWithWorkSeats?: readonly string[];
  readonly pregateWaiting: number | null; readonly pregateRoom: number | null;
  readonly landsSource?: string;
  readonly landsPerHour: number | null; readonly trainQueue?: number | null;
  /** the doctor's review waiting readings (review_waiting · review_train_waiting) — the larger joins the ledger's own pending count */
  readonly reviewWaiting?: readonly (number | null)[];
  readonly refusalTop?: readonly { cls: string; n: number }[];
}

// Shared by the capacity council and the train tick. A stale or future observation
// must not turn an expired stage table into fresh evidence.
export function meterBase(root: string, nowMs: number, maxAgeMin: number): DoctorBase {
  const empty = { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null };
  try {
    const last = tailSince(stageMeterLogPath(root), 262_144, 0)?.rows.at(-1); // not-policy: last row fits in 256 KB
    if (!last) return empty;
    const age = nowMs - atOf(last);
    if (!(age >= 0 && age <= maxAgeMin * MIN)) return empty;
    const m = last.metrics as Record<string, unknown> | undefined;
    const metric = (key: string) => {
      const value = m?.[key];
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
    };
    return { idleWithWork: metric('idle_with_work'), pregateWaiting: metric('pregate_waiting'),
      pregateRoom: metric('pregate_desk_room'), landsPerHour: metric('lands_per_hour'), trainQueue: metric('land_queue_depth'),
      reviewWaiting: ['review_waiting', 'review_train_waiting', 'review_held_prs'].map(metric) };
  } catch { return empty; }
}

export function deskReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy) {
  const t = tailSince(join(stateRoot, 'gate-desk', 'events.jsonl'), p.sources.deskTailBytes, nowMs - p.rates.windowH * HOUR, l => !l.includes('"ev":"placement"'));
  const none = { open: [] as string[], whole: true, waits: [] as number[], submitsPerHour: null, greensPerHour: null, redsPerHour: null, submits: null, done: null, green: null, oldestMin: null };
  if (!t) return none;
  // A desk that wrote nothing for this long is not a desk without greens.
  const alive = t.rows.some(r => atOf(r) <= nowMs && nowMs - atOf(r) <= p.sources.maxSnapshotAgeMin * MIN);
  const hourOk = alive && (t.covers || t.rows.some(r => atOf(r) <= nowMs - HOUR));
  const skip = new Set(p.sources.notAuthorRequesters);
  let sH = 0, gH = 0, rH = 0, sW = 0, dW = 0, gW = 0;
  const open = new Map<string, number>(); // pregate key → first submitted (ms) while not ended
  for (const r of t.rows) {
    if (r.kind !== p.sources.pregateKind || typeof r.key !== 'string') continue;
    const at = atOf(r);
    if (!Number.isFinite(at) || at > nowMs) continue;
    if (r.ev === 'submitted' && Number.isFinite(at) && !open.has(r.key)) open.set(r.key, at);
    if (r.ev === 'done' || r.ev === 'failed' || r.ev === 'lost' || r.ev === 'cancelled' || r.ev === 'expired' || r.ev === 'answered') open.delete(r.key);
  }
  for (const r of t.rows) {
    if (r.kind !== p.sources.pregateKind) continue;
    const at = atOf(r);
    if (!Number.isFinite(at) || at > nowMs || at < nowMs - p.rates.windowH * HOUR) continue;
    const hour = at >= nowMs - HOUR;
    if (r.ev === 'submitted' && !skip.has(String(r.by ?? ''))) { sW++; if (hour) sH++; }
    if (r.ev === 'done') { dW++; const green = r.rc === 0; if (green) gW++; if (hour) { if (green) gH++; else rH++; } }
  }
  return { submitsPerHour: hourOk ? sH : null, greensPerHour: hourOk ? gH : null, redsPerHour: hourOk ? rH : null,
    submits: t.covers ? sW : null, done: t.covers ? dW : null, green: t.covers ? gW : null,
    open: [...open.keys()], whole: t.covers, waits: [...open.values()].map(at => (nowMs - at) / MIN),
    oldestMin: open.size ? Math.round((nowMs - Math.min(...open.values())) / MIN) : 0 };
}

export function reviewReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy) {
  const since = nowMs - Math.max(p.rates.windowH * HOUR, p.reviewers.assignedWindowMin * MIN);
  const t = tailSince(join(stateRoot, 'stage-ledger', 'review.jsonl'), p.sources.reviewTailBytes, since);
  const none = { requestsPerHour: null, resultsPerHour: null, results: null, passed: null, rework: null, reviewers: null, waiting: null, oldestMin: null,
    pending: null as Map<string, number> | null, queued: null as Map<string, number> | null, requested: null as Set<string> | null };
  if (!t) return none;
  const hourOk = t.covers || t.rows.some(r => atOf(r) <= nowMs - HOUR);
  const pass = new Set(p.sources.passVerdicts);
  let qH = 0, rsH = 0, rsW = 0, okW = 0, rework = 0;
  let dispositionsKnown = true;
  const reviewers = new Map<string, { assigned: number; lastResultAt: number | null; openSince: number | null }>();
  const pending = new Map<string, number>(); // subject (pr@head) → first request (ms) with no result after it
  const queued = new Map<string, number>();  // … and not assigned / running either (nobody picked it up)
  const requested = new Set<string>();       // every subject with a request row in the tail
  for (const r of t.rows) {
    const at = atOf(r);
    if (!Number.isFinite(at) || at > nowMs) continue;
    const meta = (r.meta ?? {}) as Record<string, unknown>;
    const state = meta.state; const hour = at >= nowMs - HOUR; const inWindow = at >= nowMs - p.rates.windowH * HOUR;
    const who = typeof meta.reviewer === 'string' ? meta.reviewer : null;
    if (state === 'requested' && hour) qH++;
    const subject = typeof r.subject === 'string' ? r.subject : typeof meta.pr === 'number' ? `${meta.pr}@${String(meta.head ?? '')}` : null;
    if (subject && state === 'requested') { requested.add(subject); if (!pending.has(subject)) pending.set(subject, at); if (!queued.has(subject)) queued.set(subject, at); }
    if (subject && (state === 'assigned' || state === 'running')) queued.delete(subject);
    if (subject && (state === 'result' || state === 'cancelled' || state === 'superseded')) { pending.delete(subject); queued.delete(subject); }
    if (state === 'assigned' && who && at >= nowMs - p.reviewers.assignedWindowMin * MIN) {
      const x = reviewers.get(who) ?? { assigned: 0, lastResultAt: null, openSince: null }; x.assigned++; x.openSince ??= at; reviewers.set(who, x);
    }
    if (state === 'result' && meta.reviewed !== false) {
      if (hour) rsH++;
      if (inWindow) {
        rsW++;
        if (pass.has(String(meta.verdict ?? ''))) okW++;
        else if (meta.disposition === 'author-card') rework++;
        else if (meta.disposition !== 'clear') dispositionsKnown = false;
      }
      // a result answers every assignment of that reviewer before it (r1n Ⓒ②: the open clock restarts at the next assignment)
      if (who) { const x = reviewers.get(who) ?? { assigned: 0, lastResultAt: null, openSince: null }; x.lastResultAt = Math.max(x.lastResultAt ?? 0, at); x.openSince = null; reviewers.set(who, x); }
    }
  }
  return { requestsPerHour: hourOk ? qH : null, resultsPerHour: hourOk ? rsH : null, results: t.covers ? rsW : null, passed: t.covers ? okW : null,
    rework: t.covers && dispositionsKnown ? rework : null,
    reviewers: t.covers || t.rows.some(r => atOf(r) <= nowMs - p.reviewers.assignedWindowMin * MIN)
      ? [...reviewers].map(([reviewer, x]) => ({ reviewer, ...x })) : null,
    waiting: t.covers ? pending.size : null, oldestMin: t.covers ? (pending.size ? Math.round((nowMs - Math.min(...pending.values())) / MIN) : 0) : null,
    pending: t.covers ? pending : null, queued: t.covers ? queued : null, requested: t.covers ? requested : null };
}

export const isSystemLandEvent = (r: Record<string, unknown>): boolean =>
  !r.synthetic && (r.event === 'train.landed' || (r.event === 'individual.landed' && r.lane === 'individual'));

/** Distinct system-landed PRs per hour in [nowMs - windowMin * MIN, nowMs] from train ledger rows · null when unmeasured. */
export function systemLandsPerHourFromRows(
  rows: readonly Record<string, unknown>[],
  nowMs: number,
  windowMin = 60,
  covers = true,
): number | null {
  if (!Number.isFinite(windowMin) || windowMin <= 0) return null;
  const fromMs = nowMs - windowMin * MIN;
  let firstAt: number | undefined;
  let coversWindow = covers;
  const prs = new Set<string>();
  for (const r of rows) {
    const at = atOf(r);
    if (!Number.isFinite(at)) continue;
    firstAt ??= at;
    if (at <= fromMs) coversWindow = true;
    if (at >= fromMs && at <= nowMs && isSystemLandEvent(r) && (typeof r.pr === 'number' || (typeof r.pr === 'string' && r.pr.trim() !== ''))) {
      prs.add(String(r.pr));
    }
  }
  if (firstAt === undefined || !coversWindow) return null;
  return Math.round(prs.size * 60 / windowMin);
}

export function trainReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy, output?: OutputIo) {
  const merges = new Map<number, string>();
  const main = () => output ? mainLands(output, nowMs - HOUR, nowMs, p.sources.outputTimeoutMs, merges) : null;
  const t = tailSince(join(stateRoot, 'land-graph', 'train.jsonl'), p.sources.trainTailBytes, nowMs - p.rates.windowH * HOUR);
  const none = { landedPrs: null as Iterable<number> | null, running: null, waits: [] as number[], takenPerHour: null, landedPerHour: null, taken: null, landed: null, asks: null as Map<string, number> | null };
  if (!t) return { ...none, main: main(), checks: null };
  const checks = { total: 0, unmeasured: 0 };
  const hourOk = t.covers || t.rows.some(r => atOf(r) <= nowMs - HOUR);
  const waits: number[] = []; // observed green intake to take, for cars loaded in the last hour
  const active = new Set<number>();
  const intake = new Map<number, number>();
  const takeH = new Set<number>(), takeW = new Set<number>(), landW = new Set<number>();
  // REVIEW-THROUGHPUT-KPI (대표 12-18 13:5x «리뷰 요청 안 하는 것 자체가 오류»): the train's review asks (review-ask-ahead queued · asked) by pr@head
  const asks = new Map<string, number>();
  for (const r of t.rows) {
    const at = atOf(r);
    if (!Number.isFinite(at) || at > nowMs || at < nowMs - p.rates.windowH * HOUR) continue;
    const hour = at >= nowMs - HOUR;
    if (hour && !r.synthetic && r.event === 'train.check' && ['green', 'red', 'unmeasured'].includes(String(r.verdict))) {
      checks.total++;
      if (r.verdict === 'unmeasured') checks.unmeasured++;
    }
    const landed = r.event === 'train.landed' || (r.event === 'individual.landed' && r.lane === 'individual');
    if (hour && !r.synthetic && landed && typeof r.pr === 'number' && !merges.get(r.pr))
      merges.set(r.pr, typeof r.mergeSha === 'string' ? r.mergeSha : '');
    if (r.event === 'train.green-intake' && typeof r.pr === 'number' && !intake.has(r.pr)) intake.set(r.pr, at);
    if (r.event === 'train.take' && Array.isArray(r.prs)) for (const pr of r.prs) if (typeof pr === 'number') {
      const queued = intake.get(pr);
      if (hour && queued !== undefined && queued <= at) waits.push((at - queued) / MIN);
      intake.delete(pr); active.add(pr); takeW.add(pr); if (hour) takeH.add(pr);
    }
    if (r.event === 'train.serve-done' && Array.isArray(r.cars)) for (const car of r.cars) active.delete(Number(car));
    if (landed && typeof r.pr === 'number') active.delete(r.pr);
    if (landed && typeof r.pr === 'number' && !r.synthetic) { landW.add(r.pr); }
    if (r.event === 'train.review-ask-ahead' && typeof r.pr === 'number' && typeof r.head === 'string' && (r.state === 'queued' || r.state === 'asked')) {
      const k = `${r.pr}@${r.head}`; if (!asks.has(k)) asks.set(k, at);
    }
    if (landed && typeof r.pr === 'number') for (const k of [...asks.keys()]) if (k.startsWith(`${r.pr}@`)) asks.delete(k);
  }
  // A car the train took counts as landed whichever door merged it.
  const landedPrs = output ? mainLandedPrs(output, nowMs - p.rates.windowH * HOUR, nowMs, p.sources.outputTimeoutMs) : null;
  for (const pr of landedPrs ?? []) if (takeW.has(pr)) landW.add(pr);
  return { landedPrs, main: main(), checks: hourOk ? checks : null, running: t.covers ? active.size : null, waits, takenPerHour: hourOk ? takeH.size : null, landedPerHour: systemLandsPerHourFromRows(t.rows, nowMs, 60, t.covers), taken: t.covers ? takeW.size : null, landed: t.covers && (!output || landedPrs) ? landW.size : null,
    asks: t.covers ? asks : null };
}

// Handoffs are recorded per seat × cell × PR. Count the first observation of each PR
// across the retained history, so a second seat handing off an old PR cannot refresh it.
function handOutput(tail: ReturnType<typeof tailSince>, now: number, p: StageCapacityPolicy): StageReadings['handOutput'] {
  const since = now - p.rates.windowH * HOUR;
  // Window coverage cannot establish a PR's first-ever handoff, but can still measure claims.
  if (!tail) return null;
  const facts = tail.rows.filter((r): r is Fact & Record<string, unknown> =>
    r.type === 'work' && typeof r.ts === 'string' && typeof r.seat === 'string' && typeof r.cell === 'string');
  const opened = new Map<string, number>();
  const claims = new Set<string>();
  let recent = false;
  for (const e of handWorkEvents(facts)) {
    const at = Date.parse(e.ts);
    if (!Number.isFinite(at) || at > now) continue;
    if (at >= now - HOUR) {
      recent = true;
      if (e.event === 'claimed') claims.add(JSON.stringify([e.seat, e.cell]));
    }
    if (e.event === 'pr-opened' && typeof e.ref === 'string' && /^[1-9]\d*$/u.test(e.ref)) {
      opened.set(e.ref, Math.min(at, opened.get(e.ref) ?? at));
    }
  }
  if (!recent || (!tail.covers && !tail.rows.some(r => Date.parse(String(r.ts)) <= now - HOUR))) return null;
  const times = [...opened.values()];
  return { claimsPerHour: claims.size, prsPerHour: tail.complete ? times.filter(t => t >= now - HOUR).length : null,
    windowPrs: tail.complete && tail.covers ? times.filter(t => t >= since).length : null };
}

const handTail = (root: string, now: number, p: StageCapacityPolicy) =>
  tailSince(fedStatePath(root), p.sources.factsTailBytes, now - p.rates.windowH * HOUR);

export function handReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy, tail = handTail(stateRoot, nowMs, p)) {
  const dir = join(stateRoot, 'fed-state', 'snapshots');
  const fresh = (at: unknown) => typeof at === 'string' && nowMs - Date.parse(at) <= p.sources.maxSnapshotAgeMin * MIN && Date.parse(at) <= nowMs + MIN;
  const read = (f: string) => { try { return JSON.parse(readFileSync(f, 'utf8')) as Record<string, any>; } catch { return null; } };
  const sit = read(join(dir, 'situation.json')); const fed = read(join(dir, 'latest.json'));
  const hands = fed && fresh(fed.at) ? fed.totals?.hands as Record<string, unknown> | undefined : undefined;
  const n = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  // DSP joins the current board, claims, hand registry and live panes once per scan.
  // Its demand signal counts eligible idle hands only, so hands - idle is NOT working.
  const dsp = read(join(agentHome(stateRoot, 'dsp'), 'working-hands.json'));
  const scan = fresh(dsp?.at) ? dsp : null;
  const facet = scan?.facet;
  const demand = tail?.rows.filter(r => r.type === 'hand' && r.source === 'dsp' && r.state === 'demand' && fresh(r.ts)).at(-1);
  // An explicit null means roster classification failed. Only legacy scans lack the field.
  const claimable = scan && 'rosterReady' in scan ? n(scan.rosterReady)
    : n(facet?.ready) ?? n(demand?.ready) ?? (fresh(sit?.at) ? n(sit?.readyCells) : null);
  // HANDS-UNREAD-IS-NOT-ZERO: the snapshot counts only hands whose pane it saw. On 12-23 07:28 it saw none, and «0 of 0 hands work» read as a
  // healthy stage while 14 worked. Hands it did not see are named beside its numbers. When they are the larger part,
  // or one of the four numbers is missing, the hands are not measured.
  const scanned = n(facet?.working) !== null;
  const four = [n(hands?.working), n(hands?.idle), n(hands?.stalled ?? hands?.holding), n(hands?.noPane)];
  const [working, idling, holding, unseen] = four as number[];
  const seen = scanned || four.includes(null) ? null : { live: working! + idling! + holding!, working: working!, unseen: unseen! };
  const counts = scanned ? facet : seen && seen.unseen <= p.sources.handsUnseenMaxShare * (seen.live + seen.unseen) ? hands : undefined;
  const handsWorking = n(counts?.working);
  const idle = n(counts?.idle);
  const held = n(counts?.stalled ?? counts?.holding);
  const handsLive = handsWorking === null || idle === null || held === null ? null : handsWorking + idle + held;
  const eligible = idle ?? n(demand?.idle);
  const idleWithWork = eligible === null || claimable === null ? null : Math.min(eligible, claimable);
  const idleWaits = fresh(fed?.at) && Array.isArray(fed?.seats) ? fed.seats.flatMap((seat: { hand?: { state: string }; since: string }) =>
    seat?.hand?.state === 'idle' ? [(nowMs - Date.parse(seat.since)) / MIN] : []) : [];
  const idleSeats = fresh(fed?.at) && Array.isArray(fed?.seats) ? fed.seats.flatMap((seat: { seat?: string; hand?: { state: string } }) =>
    seat?.hand?.state === 'idle' && typeof seat.seat === 'string' && seat.seat ? [seat.seat] : []) : [];
  const supplyRate = fresh(sit?.at) && Number.isFinite(sit?.readyToClaimPerH) ? sit?.readyToClaimPerH : null;
  return { idleWaits, idleSeats, supplyRate, claimable, handsWorking, handsLive, idleWithWork, handsSeen: seen };
}

/** Mean working hands over the window from this ledger's own rows ⊕ now (null = nothing measured). */
export function meanWorkingHands(stateRoot: string, nowMs: number, p: StageCapacityPolicy, now: number | null): number | null {
  const t = tailSince(join(stageCapacityHome(stateRoot), 'desired.jsonl'), 2_000_000, nowMs - p.rates.windowH * HOUR); // not-policy: own-ledger tail (one row per 5-min tick ≈ 3 KB)
  const xs: number[] = now === null ? [] : [now];
  for (const r of t?.rows ?? []) {
    if (atOf(r) < nowMs - p.rates.windowH * HOUR) continue;
    const v = (r.stages as { id: string; value: number | null }[] | undefined)?.find(s => s.id === 'hands')?.value;
    if (typeof v === 'number') xs.push(v);
  }
  return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null;
}

/** The review stage's input (대표 12-18 13:5x): review-required PRs = requests with no result ∪ train review asks with no request row at all
 *  (missing) · the oldest queued (requested, never picked up · or asked and never requested) · the PRs behind it (the lever's subjects). */
function reviewQueue(rv: ReturnType<typeof reviewReadings>, tr: ReturnType<typeof trainReadings>, nowMs: number, base: DoctorBase, unread: ReadonlySet<string> | null | undefined) {
  // Where the open PRs are listed, the line is the PRs without a result, whoever asked. The request ledger and the doctor's count are parts of it.
  if (unread === null) return { reviewWaiting: null, reviewOldestMin: null, reviewMissing: null, reviewQueuedOldest: undefined };
  if (!rv.pending || !rv.queued || !rv.requested || !tr.asks) return { reviewWaiting: unread ? unread.size : maxOf([rv.waiting, ...(base.reviewWaiting ?? [])]), reviewOldestMin: rv.oldestMin, reviewMissing: null, reviewQueuedOldest: undefined };
  const missing = [...tr.asks].filter(([k]) => !rv.requested!.has(k));
  const waiting = new Set([...rv.pending.keys(), ...missing.map(([k]) => k)]);
  const queued = new Map(rv.queued);
  for (const [k, at] of missing) queued.set(k, Math.min(at, queued.get(k) ?? at));
  const oldest = [...queued].filter(([k]) => !unread || unread.has(k)).sort((a, b) => a[1] - b[1]).slice(0, 5).map(([k, at]) => {
    const [pr, head] = k.split('@'); return { pr: Number(pr), head: head ?? '', ageMin: Math.round((nowMs - at) / MIN) };
  });
  return { reviewWaiting: unread ? unread.size : maxOf([waiting.size, ...(base.reviewWaiting ?? [])]), reviewOldestMin: oldest[0]?.ageMin ?? 0, reviewMissing: missing.length, reviewQueuedOldest: oldest };
}

const maxOf = (xs: readonly (number | null | undefined)[]): number | null => {
  const ns = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return ns.length ? Math.max(...ns) : null;
};

/** PRs ready for review whose head has no result, asked for or not: on 12-23 the request ledger read 35 while 548 waited. null = the list or main was not read. */
function withoutReview(stateRoot: string, open: readonly OpenHead[] | null, landed: Iterable<number> | null): ReadonlySet<string> | null {
  if (!open || !landed) return null;
  let files: string[];
  try { files = readdirSync(join(stateRoot, 'review-results')); } catch { return null; }
  const answered = new Set(files.flatMap(f => { const m = /^(?:pr|terra)-(\d+)-([0-9a-f]{12})/u.exec(f); return m ? [`${m[1]}@${m[2]}`] : []; }));
  const gone = new Set(landed);
  return new Set(open.filter(x => !x.draft && !gone.has(x.number) && !answered.has(`${x.number}@${x.head.slice(0, 12)}`)).map(x => `${x.number}@${x.head}`));
}

/** Judge sign events in the last hour, from the butler's decision ledger. A partial or broken ledger is not zero. */
export function judgeSignsPerHour(stateRoot: string, nowMs: number): number | null {
  const path = join(stateRoot, 'loop-agents/judge-butler/cases.jsonl');
  try {
    // Without the rotated history we cannot establish that this file covers the window.
    if (existsSync(`${path}.1`)) return null;
    const lines = readFileSync(path, 'utf8').split('\n').filter(line => line.trim());
    if (!lines.length) return null;
    let count = 0;
    for (const line of lines) {
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object' || typeof row.kind !== 'string' || typeof row.at !== 'string') return null;
      const at = Date.parse(row.at);
      if (!Number.isFinite(at)) return null;
      if (row.kind === 'sign' && at > nowMs - HOUR && at <= nowMs) count++;
    }
    return count;
  } catch { return null; }
}

export function gatherReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy, base: DoctorBase): StageReadings {
  const desk = deskReadings(stateRoot, nowMs, p); const rv = reviewReadings(stateRoot, nowMs, p); const tr = trainReadings(stateRoot, nowMs, p, base.output);
  const tail = handTail(stateRoot, nowMs, p);
  const hands = handReadings(stateRoot, nowMs, p, tail);
  const output = handOutput(tail, nowMs, p);
  const fresh = (path: string) => {
    try {
      const doc = JSON.parse(readFileSync(join(stateRoot, path), 'utf8'));
      const age = nowMs - Date.parse(doc.at);
      if (age >= 0 && age <= p.sources.maxSnapshotAgeMin * MIN) return doc;
    } catch { /* missing sample */ }
  };
  const slots = fresh('loop-agents/guardian/stage-slots.json')?.stages;
  const lanes = fresh('gate-desk/last-scale.json')?.lanes;
  const lane = Array.isArray(lanes) ? lanes.find(l => l?.lane === 'pregate' && !l.jobKind)
    ?? lanes.find(l => l?.lane === 'pregate' && l.jobKind === p.sources.pregateKind) : null;
  const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
  const cap = (id: string) => n(slots?.[id]?.cap);
  const rail = (() => {
    try {
      const kinds = loadRailPolicy().policy?.installKinds;
      const rows = projectRail(readRailRows(stateRoot)).entries.filter(e => kinds?.includes(e.kind) && Date.parse(e.requestedAt) <= nowMs);
      if (!rows.length) return;
      const open = rows.filter(e => e.outcome === 'open');
      const unknown = open.filter(e => nowMs - Date.parse(e.requestedAt) >= p.board.railOpenMaxMin * MIN ||
        rows.some(later => later.kind === e.kind && later.requestedAt > e.requestedAt && later.endedAt && Date.parse(later.endedAt) <= nowMs));
      const dead = new Set(unknown.map(e => e.id));
      const waits = open.filter(e => !dead.has(e.id)).map(e => (nowMs - Date.parse(e.requestedAt)) / MIN);
      return { waits, queue: waits.length, endUnknown: unknown.length, throughput: rows.filter(e => e.outcome === 'ok' && e.endedAt && Date.parse(e.endedAt) >= nowMs - HOUR && Date.parse(e.endedAt) <= nowMs).length };
    } catch { return; }
  })();
  const signals = tailSince(join(stateRoot, 'loop-agents/guardian/stage-signals.jsonl'), p.sources.deskTailBytes, nowMs - HOUR);
  const sample = (id: string) => {
    const row = signals?.rows.slice().reverse().find(x => x.stage === id && atOf(x) <= nowMs && nowMs - atOf(x) <= p.sources.maxSnapshotAgeMin * MIN);
    return { queue: n(row?.waiting), running: n(row?.inflight), room: cap(id) ?? n(row?.cap), median: n(slots?.[id]?.waitP50Min),
      waits: Array.isArray(row?.waitMinutes) ? row.waitMinutes : undefined };
  };
  const impl = sample('impl');
  const land = { ...sample('land'), running: tr.running, waits: tr.waits };
  const review = sample('review');
  const evidence = (require('../stage-slots/judge-evidence.js') as typeof import('../stage-slots/judge-evidence.js')).judgeEvidenceDemand(stateRoot, nowMs);
  const ended = base.output ? endedPrs(base.output, nowMs - p.rates.windowH * HOUR, nowMs, p.sources.outputTimeoutMs) : null;
  const unread = base.output?.open ? withoutReview(stateRoot, base.output.open(stateRoot, nowMs, p.sources.maxSnapshotAgeMin * MIN), tr.landedPrs) : undefined;
  // Far fewer greens than landings means the checks ran elsewhere. A quiet hour is weighed by the whole window. Main unread = nothing to weigh against.
  const enough = p.rates.minSamples, landedW = tr.landedPrs ? new Set(tr.landedPrs).size : null;
  const [greens, lands] = tr.main !== null && tr.main >= enough ? [desk.greensPerHour, tr.main] : [desk.green, landedW];
  const part = !base.output || desk.greensPerHour === null ? null : tr.main === null ? '착지를 못 읽어 견줄 수 없음'
    : greens !== null && lands !== null && lands >= enough && greens < lands * p.sources.partialBelowLanded ? `창구가 본 초록 ${greens} · 착지 ${lands}` : null;
  return {
    ...(part ? { partial: { pregate: part } } : {}),
    causes: gatherCauses(stateRoot, nowMs, p, { pregate: desk.open, pregateWhole: desk.whole, landed: tr.landedPrs, tailSince }),
    handOutput: output,
    flow: {
      supply: { throughput: hands.supplyRate, waits: hands.idleWaits },
      hands: { waits: impl.waits, running: hands.handsWorking, room: hands.handsLive, throughput: output?.claimsPerHour },
      impl: { ...impl, running: hands.handsWorking },
      review: { ...review, running: review.running ?? (rv.pending && rv.queued ? rv.pending.size - rv.queued.size : null),
        waits: review.waits ?? [...(rv.queued?.values() ?? [])].map(t => (nowMs - t) / MIN) },
      pregate: { running: n(lane?.running), waits: desk.waits },
      judge: { queue: evidence?.wholeQueue, waits: evidence?.waitMinutes,
        room: evidence?.cap, throughput: judgeSignsPerHour(stateRoot, nowMs), median: evidence?.waitP50Min,
        hourlyTarget: (require('../stage-slots/live.js') as typeof import('../stage-slots/live.js')).liveThroughputTargets().greensPerHour },
      train: land, 'cheap-check': sample('cheap-check'), land, 'rail-install': rail,
    },
    claimable: hands.claimable, handsWorking: hands.handsWorking, handsLive: hands.handsLive, handsSeen: hands.handsSeen,
    idleWithWork: base.idleWithWork ?? hands.idleWithWork,
    ...((base.idleWithWorkSeats?.length ? base.idleWithWorkSeats : (hands.idleSeats.length ? hands.idleSeats : undefined))
      ? { idleWithWorkSeats: base.idleWithWorkSeats?.length ? base.idleWithWorkSeats : hands.idleSeats } : {}),
    checks: tr.checks,
    submitsPerHour: base.output ? createdPrs(base.output, nowMs - HOUR, nowMs, p.sources.outputTimeoutMs) : desk.submitsPerHour,
    pregateGreensPerHour: part ? null : desk.greensPerHour, pregateRedsPerHour: part ? null : desk.redsPerHour,
    pregateWaiting: n(lane?.queued) ?? base.pregateWaiting, pregateRoom: n(lane?.room) ?? base.pregateRoom,
    reviewRequestsPerHour: rv.requestsPerHour, reviewResultsPerHour: rv.resultsPerHour,
    trainTakenPerHour: tr.takenPerHour, trainQueue: base.trainQueue ?? land.queue,
    landsPerHour: base.output ? tr.main : (base.landsSource ? base.landsPerHour : base.landsPerHour ?? tr.landedPerHour),
    systemLandsPerHour: tr.landedPerHour,
    ...reviewQueue(rv, tr, nowMs, base, unread),
    pregateOldestMin: desk.oldestMin, ...(base.refusalTop ? { refusalTop: base.refusalTop } : {}),
    window: { taken: tr.taken, landed: tr.landed, reviewResults: rv.results, reviewPassed: rv.passed, reviewRework: rv.rework, pregateDone: desk.done, pregateGreen: desk.green,
      prsRead: ended?.read ?? null, prsEnded: ended?.ended ?? null, prsLanded: ended?.landed ?? null,
      submits: desk.submits, handsWorkingMean: meanWorkingHands(stateRoot, nowMs, p, hands.handsWorking) },
    reviewers: rv.reviewers,
  };
}

export function writeTable(stateRoot: string, t: StageTable, readings?: StageReadings): void {
  const home = stageCapacityHome(stateRoot);
  mkdirSync(home, { recursive: true });
  appendFileSync(join(home, 'desired.jsonl'), `${JSON.stringify(t)}\n`);
  const tmp = join(home, `latest.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ ...t, met: metMap(t), readings }, null, 1));
  renameSync(tmp, join(home, 'latest.json'));
}

/** The latest table if not older than maxAgeMin (null = none / stale / unreadable). */
export function readLatestTable(stateRoot: string, nowMs: number, maxAgeMin: number): (StageTable & { readings?: StageReadings }) | null {
  try {
    const t = JSON.parse(readFileSync(join(stageCapacityHome(stateRoot), 'latest.json'), 'utf8')) as StageTable;
    const at = Date.parse(t.at);
    return Number.isFinite(at) && nowMs - at <= maxAgeMin * MIN && at <= nowMs + MIN ? t : null;
  } catch { return null; }
}

/** One tick: readings → fold → write. Returns the table. */
export function pipelineBoard(root: string, now: number, lastResort = false) {
  try {
    const c = loadStageCapacity(undefined, undefined, root).council, table = readLatestTable(root, now, lastResort ? Number.MAX_SAFE_INTEGER / MIN : c.tableMaxAgeMin);
    return table?.stages?.length && table.stages.every(s => s.lever) ? { at: table.at, stages: table.stages, verdict: table.verdict, tooOld: now - Date.parse(table.at) > c.tableLastResortMin * MIN } : null;
  } catch { return null; }
}

export function stageCapacityTick(stateRoot: string, nowMs: number, landTarget: number, base: DoctorBase, policy = loadStageCapacity(undefined, undefined, stateRoot)): StageTable {
  const readings = gatherReadings(stateRoot, nowMs, policy, base);
  const table = foldStageTable(readings, landTarget, policy, nowMs);
  // Keep the inputs only in latest.json, not in every historical desired row.
  writeTable(stateRoot, table, readings);
  return table;
}

/** The self-breach door's flow read for an organ (kit/elan-organ/self-breach-act) · null = no fresh evidence or no such KPI. */
export function stageFlowRead(stateRoot: string, actor: string, kpi: string, now: Date, maxAgeMin = 30): { kpi: string; dir: 'at_least' | 'at_most'; value: number | null; target: number; held?: string; front?: 'land'; frontHeld?: true } | null {
  const t = readLatestTable(stateRoot, now.getTime(), maxAgeMin); // not-policy: a table older than six doctor ticks is not a reading
  const { organFlow } = require('./index.js') as typeof import('./index.js');
  const saved = () => t ? organFlow(t, actor, kpi) : null;
  if (kpi !== 'train_throughput' || process.env.ELANOUS_PHASE_OFF === '1') return saved();

  // OP can change the target between ticks. Rejudge pressure and suppression
  // together, without refreshing the sample or writing a new stage table.
  const { liveActive } = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
  let landsPerHour: number;
  try {
    const { active, rows } = liveActive(stateRoot, now.getTime(), { write: false });
    if (t && !rows.length) return saved();
    landsPerHour = active.targets.landsPerHour;
  } catch { return saved(); }
  if (t && (!t.readings || landsPerHour === t.landTarget)) return saved();
  const policy = loadStageCapacity(undefined, undefined, stateRoot);
  if (t?.readings) return organFlow(foldStageTable(t.readings, landsPerHour, policy, Date.parse(t.at)), actor, kpi);

  // The liaison fallback measures lands_per_hour, which cannot satisfy the
  // train rule. Recover only from a fresh rate and queue in the same meter row.
  const base = meterBase(stateRoot, now.getTime(), Math.min(maxAgeMin, policy.sources.maxSnapshotAgeMin));
  if (base.landsPerHour === null || base.trainQueue == null) return null;
  const readings = gatherReadings(stateRoot, now.getTime(), policy, base);
  return organFlow(foldStageTable(readings, landsPerHour, policy, now.getTime()), actor, kpi);
}
