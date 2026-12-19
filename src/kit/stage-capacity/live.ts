// kit/stage-capacity/live — the readings of the stage table from 1st-class ledgers (⛔ logs.db) and the desired row it writes.
// Sources (all under <stateRoot>): gate-desk/events.jsonl (pregate submitted · done rc) · stage-ledger/review.jsonl (requested · assigned ·
// result) · land-graph/train.jsonl (take · landed) · fed-state/snapshots/situation.json (readyCells) ⊕ latest.json (hands) · the doctor's
// own readings (idle-with-work · pregate wait/room · lands/h · train queue · refusal classes) handed in as `base`.
// A tail that does not reach back over a window is «unmeasured» for that window (null), never a short count.
// Output: <stateRoot>/stage-capacity/desired.jsonl (one row per tick) ⊕ latest.json (the row ⊕ the `met` map the Rx verify probes read).
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fedStatePath, type Fact } from '../../fed-state/ledger.js';
import { handWorkEvents } from '../../fed-state/work-event.js';
import { parse } from 'yaml';
import { foldStageTable, metMap, parseStageCapacityPolicy, type StageCapacityPolicy, type StageReadings, type StageTable } from './index.js';

const MIN = 60_000; // not-policy: unit conversion
const HOUR = 60 * MIN; // not-policy: «per hour» = 60 min

export const stageCapacityPolicyPath = (root = resolve(import.meta.dir, '../../..')) => join(root, 'graphs', 'policies', 'stage-capacity.yaml');
export const stageCapacityHome = (stateRoot: string) => join(stateRoot, 'stage-capacity');

/** liaison-map rnr A of a domain (one address) · null otherwise. */
export function liaisonOwner(domain: string): string | null {
  const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const a = loadLiaisonMap()?.rnr.domains.get(domain)?.A;
  return Array.isArray(a) && a.length === 1 ? String(a[0]).toUpperCase() : null;
}

export function loadStageCapacity(path = stageCapacityPolicyPath(), ownerOf = liaisonOwner): StageCapacityPolicy {
  const r = parseStageCapacityPolicy(parse(readFileSync(path, 'utf8')), ownerOf);
  if (!r.policy) throw new Error(`stage-capacity.yaml refused: ${r.errors.join(' · ')}`);
  return r.policy;
}

/** The lever rules (stage-capacity.yaml levers) — refused when absent (no invented default). */
export function loadStageCapacityLevers(path = stageCapacityPolicyPath()): { idleClaimMaxPerPull: number; reviewRefireMaxPerPull: number } {
  const l = (parse(readFileSync(path, 'utf8')) as { levers?: Record<string, unknown> }).levers ?? {};
  const int = (k: string) => { const v = l[k]; if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`stage-capacity.yaml levers.${k}: a positive integer`); return v; };
  return { idleClaimMaxPerPull: int('idle_claim_max_per_pull'), reviewRefireMaxPerPull: int('review_refire_max_per_pull') };
}

/** Tail rows of a jsonl and whether the tail reaches back to `sinceMs` (the whole file, or its first kept row is at/before it). */
export function tailSince(path: string, bytes: number, sinceMs: number): { rows: Record<string, unknown>[]; covers: boolean } | null {
  if (!existsSync(path)) return null;
  const size = statSync(path).size;
  const start = Math.max(0, size - bytes);
  const fd = openSync(path, 'r');
  let text: string;
  try { const buf = Buffer.alloc(size - start); readSync(fd, buf, 0, buf.length, start); text = buf.toString('utf8'); } finally { closeSync(fd); }
  const lines = text.split('\n'); if (start > 0) lines.shift();
  const rows: Record<string, unknown>[] = [];
  for (const l of lines) { if (!l.trim()) continue; try { const v = JSON.parse(l) as unknown; if (v && typeof v === 'object') rows.push(v as Record<string, unknown>); } catch { /* a torn line */ } }
  const first = rows.length ? Date.parse(String(rows[0]!.at ?? rows[0]!.ts ?? '')) : NaN;
  return { rows, covers: start === 0 || (Number.isFinite(first) && first <= sinceMs) };
}
const atOf = (r: Record<string, unknown>) => Date.parse(String(r.at ?? ''));

/** What the doctor already measured this tick (handed in · null = unmeasured). */
export interface DoctorBase {
  readonly idleWithWork: number | null; readonly idleWithWorkSeats?: readonly string[];
  readonly pregateWaiting: number | null; readonly pregateRoom: number | null;
  readonly landsPerHour: number | null; readonly trainQueue?: number | null;
  /** the doctor's review waiting readings (review_waiting · review_train_waiting) — the larger joins the ledger's own pending count */
  readonly reviewWaiting?: readonly (number | null)[];
  readonly refusalTop?: readonly { cls: string; n: number }[];
}

export function deskReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy) {
  const t = tailSince(join(stateRoot, 'gate-desk', 'events.jsonl'), p.sources.deskTailBytes, nowMs - p.rates.windowH * HOUR);
  const none = { submitsPerHour: null, greensPerHour: null, redsPerHour: null, submits: null, done: null, green: null, oldestMin: null };
  if (!t) return none;
  const hourOk = t.covers || t.rows.some(r => atOf(r) <= nowMs - HOUR);
  const skip = new Set(p.sources.notAuthorRequesters);
  let sH = 0, gH = 0, rH = 0, sW = 0, dW = 0, gW = 0;
  const open = new Map<string, number>(); // pregate key → first submitted (ms) while not ended
  for (const r of t.rows) {
    if (r.kind !== p.sources.pregateKind || typeof r.key !== 'string') continue;
    const at = atOf(r);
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
    oldestMin: open.size ? Math.round((nowMs - Math.min(...open.values())) / MIN) : 0 };
}

export function reviewReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy) {
  const since = nowMs - Math.max(p.rates.windowH * HOUR, p.reviewers.assignedWindowMin * MIN);
  const t = tailSince(join(stateRoot, 'stage-ledger', 'review.jsonl'), p.sources.reviewTailBytes, since);
  const none = { requestsPerHour: null, resultsPerHour: null, results: null, passed: null, reviewers: null, waiting: null, oldestMin: null,
    pending: null as Map<string, number> | null, queued: null as Map<string, number> | null, requested: null as Set<string> | null };
  if (!t) return none;
  const hourOk = t.covers || t.rows.some(r => atOf(r) <= nowMs - HOUR);
  const pass = new Set(p.sources.passVerdicts);
  let qH = 0, rsH = 0, rsW = 0, okW = 0;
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
      if (inWindow) { rsW++; if (pass.has(String(meta.verdict ?? ''))) okW++; }
      // a result answers every assignment of that reviewer before it (r1n Ⓒ②: the open clock restarts at the next assignment)
      if (who) { const x = reviewers.get(who) ?? { assigned: 0, lastResultAt: null, openSince: null }; x.lastResultAt = Math.max(x.lastResultAt ?? 0, at); x.openSince = null; reviewers.set(who, x); }
    }
  }
  return { requestsPerHour: hourOk ? qH : null, resultsPerHour: hourOk ? rsH : null, results: t.covers ? rsW : null, passed: t.covers ? okW : null,
    reviewers: [...reviewers].map(([reviewer, x]) => ({ reviewer, ...x })),
    waiting: t.covers ? pending.size : null, oldestMin: t.covers ? (pending.size ? Math.round((nowMs - Math.min(...pending.values())) / MIN) : 0) : null,
    pending: t.covers ? pending : null, queued: t.covers ? queued : null, requested: t.covers ? requested : null };
}

export function trainReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy) {
  const t = tailSince(join(stateRoot, 'land-graph', 'train.jsonl'), p.sources.trainTailBytes, nowMs - p.rates.windowH * HOUR);
  const none = { takenPerHour: null, landedPerHour: null, taken: null, landed: null, asks: null as Map<string, number> | null };
  if (!t) return none;
  const hourOk = t.covers || t.rows.some(r => atOf(r) <= nowMs - HOUR);
  const takeH = new Set<number>(), takeW = new Set<number>(), landH = new Set<number>(), landW = new Set<number>();
  // REVIEW-THROUGHPUT-KPI (대표 12-18 13:5x «리뷰 요청 안 하는 것 자체가 오류»): the train's review asks (review-ask-ahead queued · asked) by pr@head
  const asks = new Map<string, number>();
  for (const r of t.rows) {
    const at = atOf(r);
    if (!Number.isFinite(at) || at > nowMs || at < nowMs - p.rates.windowH * HOUR) continue;
    const hour = at >= nowMs - HOUR;
    if (r.event === 'train.take' && Array.isArray(r.prs)) for (const pr of r.prs) if (typeof pr === 'number') { takeW.add(pr); if (hour) takeH.add(pr); }
    if (r.event === 'train.landed' && typeof r.pr === 'number' && !r.synthetic) { landW.add(r.pr); if (hour) landH.add(r.pr); }
    if (r.event === 'train.review-ask-ahead' && typeof r.pr === 'number' && typeof r.head === 'string' && (r.state === 'queued' || r.state === 'asked')) {
      const k = `${r.pr}@${r.head}`; if (!asks.has(k)) asks.set(k, at);
    }
    if (r.event === 'train.landed' && typeof r.pr === 'number') for (const k of [...asks.keys()]) if (k.startsWith(`${r.pr}@`)) asks.delete(k);
  }
  return { takenPerHour: hourOk ? takeH.size : null, landedPerHour: hourOk ? landH.size : null, taken: t.covers ? takeW.size : null, landed: t.covers ? landW.size : null,
    asks: t.covers ? asks : null };
}

// Handoffs are recorded per seat × cell × PR. Count the first observation of each PR
// across the retained history, so a second seat handing off an old PR cannot refresh it.
function handOutput(root: string, now: number, p: StageCapacityPolicy): StageReadings['handOutput'] {
  const since = now - p.rates.windowH * HOUR;
  const tail = tailSince(fedStatePath(root), p.sources.factsTailBytes, since);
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
  return { claimsPerHour: claims.size, prsPerHour: times.filter(t => t >= now - HOUR).length,
    windowPrs: tail.covers ? times.filter(t => t >= since).length : null };
}

export function handReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy) {
  const dir = join(stateRoot, 'fed-state', 'snapshots');
  const fresh = (at: unknown) => typeof at === 'string' && nowMs - Date.parse(at) <= p.sources.maxSnapshotAgeMin * MIN && Date.parse(at) <= nowMs + MIN;
  const read = (f: string) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, any>; } catch { return null; } };
  const sit = read('situation.json'); const fed = read('latest.json');
  const hands = fed && fresh(fed.at) ? fed.totals?.hands as Record<string, unknown> | undefined : undefined;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const working = n(hands?.working);
  const live = hands ? [hands.working, hands.idle, hands.holding].reduce<number | null>((s, v) => (s === null || n(v) === null ? null : s + (v as number)), 0) : null;
  return { claimable: sit && fresh(sit.at) ? n(sit.readyCells) : null, handsWorking: working, handsLive: live };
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
function reviewQueue(rv: ReturnType<typeof reviewReadings>, tr: ReturnType<typeof trainReadings>, nowMs: number, base: DoctorBase) {
  if (!rv.pending || !rv.queued || !rv.requested || !tr.asks) return { reviewWaiting: maxOf([rv.waiting, ...(base.reviewWaiting ?? [])]), reviewOldestMin: rv.oldestMin, reviewMissing: null, reviewQueuedOldest: undefined };
  const missing = [...tr.asks].filter(([k]) => !rv.requested!.has(k));
  const waiting = new Set([...rv.pending.keys(), ...missing.map(([k]) => k)]);
  const queued = new Map(rv.queued);
  for (const [k, at] of missing) queued.set(k, Math.min(at, queued.get(k) ?? at));
  const oldest = [...queued].sort((a, b) => a[1] - b[1]).slice(0, 5).map(([k, at]) => {
    const [pr, head] = k.split('@'); return { pr: Number(pr), head: head ?? '', ageMin: Math.round((nowMs - at) / MIN) };
  });
  return { reviewWaiting: maxOf([waiting.size, ...(base.reviewWaiting ?? [])]), reviewOldestMin: oldest[0]?.ageMin ?? 0, reviewMissing: missing.length, reviewQueuedOldest: oldest };
}

const maxOf = (xs: readonly (number | null | undefined)[]): number | null => {
  const ns = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return ns.length ? Math.max(...ns) : null;
};

export function gatherReadings(stateRoot: string, nowMs: number, p: StageCapacityPolicy, base: DoctorBase): StageReadings {
  const desk = deskReadings(stateRoot, nowMs, p); const rv = reviewReadings(stateRoot, nowMs, p); const tr = trainReadings(stateRoot, nowMs, p);
  const hands = handReadings(stateRoot, nowMs, p);
  return {
    handOutput: handOutput(stateRoot, nowMs, p),
    claimable: hands.claimable, handsWorking: hands.handsWorking, handsLive: hands.handsLive,
    idleWithWork: base.idleWithWork, ...(base.idleWithWorkSeats ? { idleWithWorkSeats: base.idleWithWorkSeats } : {}),
    submitsPerHour: desk.submitsPerHour, pregateGreensPerHour: desk.greensPerHour, pregateRedsPerHour: desk.redsPerHour,
    pregateWaiting: base.pregateWaiting, pregateRoom: base.pregateRoom,
    reviewRequestsPerHour: rv.requestsPerHour, reviewResultsPerHour: rv.resultsPerHour,
    trainTakenPerHour: tr.takenPerHour, trainQueue: base.trainQueue ?? null,
    landsPerHour: base.landsPerHour ?? tr.landedPerHour,
    ...reviewQueue(rv, tr, nowMs, base),
    pregateOldestMin: desk.oldestMin, ...(base.refusalTop ? { refusalTop: base.refusalTop } : {}),
    window: { taken: tr.taken, landed: tr.landed, reviewResults: rv.results, reviewPassed: rv.passed, pregateDone: desk.done, pregateGreen: desk.green,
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
export function stageCapacityTick(stateRoot: string, nowMs: number, landTarget: number, base: DoctorBase, policy = loadStageCapacity()): StageTable {
  const readings = gatherReadings(stateRoot, nowMs, policy, base);
  const table = foldStageTable(readings, landTarget, policy, nowMs);
  // Keep the inputs only in latest.json, not in every historical desired row.
  writeTable(stateRoot, table, readings);
  return table;
}

/** The self-breach door's flow read for an organ (kit/elan-organ/self-breach-act) · null = no fresh table or no such KPI. */
export function stageFlowRead(stateRoot: string, actor: string, kpi: string, now: Date, maxAgeMin = 30): { kpi: string; dir: 'at_least' | 'at_most'; value: number | null; target: number; held?: string } | null {
  const t = readLatestTable(stateRoot, now.getTime(), maxAgeMin); // not-policy: a table older than six doctor ticks is not a reading
  if (!t) return null;
  const { organFlow } = require('./index.js') as typeof import('./index.js');
  // OP can change the target between doctor ticks. Queue thresholds and suppression
  // depend on that target too. Rejudge the same sample without refreshing its age.
  if (t.readings && kpi === 'train_throughput' && process.env.ELANOUS_PHASE_OFF !== '1') {
    const { liveActive } = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
    let landsPerHour: number;
    try {
      const { active, rows } = liveActive(stateRoot, now.getTime(), { write: false });
      if (!rows.length) return organFlow(t, actor, kpi);
      landsPerHour = active.targets.landsPerHour;
    } catch { return organFlow(t, actor, kpi); }
    if (landsPerHour !== t.landTarget) {
      return organFlow(foldStageTable(t.readings, landsPerHour, loadStageCapacity(), Date.parse(t.at)), actor, kpi);
    }
  }
  return organFlow(t, actor, kpi);
}
