import { debug } from '../../debug/log.js';
import { mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome, BUTLER_SEAT } from '../../judge-butler/memory.js';
import { requestReviewBodies } from '../fleet-conductor/review-share.js';
import { opsNumber } from '../ops-values/reader.js';
import { loadJudgeQueuePolicy } from '../judge-queue/index.js';
import { shardCount } from '../judge-queue/shards.js';
import { launchKey, submit, TERMINAL, type RoomHost } from '../gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../gate-desk/live.js';
import { liveJudgeFleet } from '../gate-desk/judge-fleet.js';
import { gatePlacement } from '../gate-desk/placement.js';
import { thisHost } from '../brain-door/live.js';
import { liveStageSlotsPolicy, stageSlotsSnapshotPath } from '../stage-slots/live.js';
import { failures } from '../failure-inbox/index.js';
import { resourceFacts } from '../resource-facts/index.js';
import { loadCapacityPolicy } from '../resource-facts/capacity.js';
import { batchSlots, loadFleetBatchPolicy } from '../../worker/fleet-batch-capacity.js';

const minute = 60_000, hour = 60 * minute;
const home = (root: string) => join(root, 'loop-agents/review-loop');
function read(path: string) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}
export type Goal = { kind: 'sim-scene' | 'e4-evidence'; params: Record<string,string> };
type Pending = { cell: string; since: string; lane: string };
export function pressure(rows: readonly { since: string }[], now: number) {
  const ages = rows.map(r => (now - Date.parse(r.since)) / minute).filter(a => a >= 0).sort((a,b) => a-b);
  const m = ages.length >> 1;
  return ages.length ? (ages[m]! + ages[ages.length - m - 1]!) / 2 : 0;
}

export function fleetRoom(now: number, hosts: readonly RoomHost[]) {
  const policy = loadFleetBatchPolicy(), maxAge = loadCapacityPolicy().maxFactAgeMin * minute;
  const facts = resourceFacts({ now: new Date(now) }).hosts;
  const pool = hosts.flatMap(h => {
    const f = facts.find(x => x.host === h.host);
    const age = now - Date.parse(f?.loadAt ?? f?.factsAt ?? '');
    if (!f || f.hq || !f.ncpu || f.load1 == null || !f.memAvailGb || !(age >= 0 && age <= maxAge)) return [];
    const { slots } = batchSlots({ hostname: h.host, cpus: f.ncpu, load1: f.load1, totalRamMb: null, freeRamMb: f.memAvailGb * 1024 }, policy);
    return Array.from({ length: Math.min(slots, h.free, h.slotCap ?? h.free) }, (_, index) => ({ host: h.host, index }));
  });
  return pool.sort((a, b) => a.index - b.index).map(row => row.host);
}

/** The seats of a server as the placement of a review reads them. cap null = nobody set one. */
export interface ReviewSeats { readonly host: string; readonly cap: number | null; readonly inflight?: number }
function liveSeats(root: string): readonly ReviewSeats[] {
  try {
    return (require('../../agent-substrate/review-placement.js') as typeof import('../../agent-substrate/review-placement.js')).livePlacementDeps(root, { loopRoute: 'review' }).hosts().hosts;
  } catch (error) {
    // Unread seats narrow nothing: each review asks for its seat itself, as before.
    debug.log('review-loop', 'seats-unread', { error: String(error) }, { level: 'warn' });
    return [];
  }
}

/** Only as many starts for a server as it has free seats. The room above is CPU and memory. The placement also keeps a number of reviews for each
 *  server, and on 12-31 that number was 0 for every server the loop named: 143 reviews in five hours waited there up to ten minutes and ended
 *  «review cap 0», while three other servers had 17 free seats. A server the placement does not list stays: the review itself asks again. */
export function onlySeats(hosts: readonly string[], seats: readonly ReviewSeats[]): string[] {
  const left = new Map(seats.map(s => [s.host, Math.max(0, (s.cap ?? 0) - (s.inflight ?? 0))]));
  return hosts.filter(h => { const n = left.get(h); if (n === undefined) return true; left.set(h, n - 1); return n > 0; });
}

export function liveFleetRoom(root: string, now: number, seats: (root: string) => readonly ReviewSeats[] = liveSeats) {
  const snap = read(stageSlotsSnapshotPath(root));
  const age = now - Date.parse(snap?.at);
  const fresh = age >= 0 && age <= liveStageSlotsPolicy().snapshotMaxAgeMin * minute;
  // FAIL-STRUCT-F4B00A0F49D045828A12-1904: a missing/expired snapshot is unreadable, not capacity zero —
  // clipping to 0 collapsed healthy live fleets into "no hosts" and escalated into structural cells.
  // Fresh snapshots keep the exact prior semantics: cap value, absent stage entry = 0.
  const cap = (stage: string) => {
    if (!fresh) return null;
    const stages = snap.stages ?? {};
    return Number.isSafeInteger(stages[stage]?.cap) ? Math.max(0, stages[stage].cap) : 0;
  };
  const stage = (name: string, bodies: readonly RoomHost[], seated = (hosts: string[]) => hosts) => {
    const c = cap(name);
    const room = seated(fleetRoom(now, bodies));
    return c === null ? room : room.slice(0, c);
  };
  const reviewPlacement = require('../../agent-substrate/review-placement.js') as typeof import('../../agent-substrate/review-placement.js');
  const starts: Record<string, number> = {};
  const reviewHosts = seats(root).map(h => ({ load1: null, ncpu: null, ...h }));
  const decided = reviewPlacement.decideReviewPlacement(
    { localHost: thisHost(), localCap: 0, hosts: reviewHosts, env: {} as NodeJS.ProcessEnv, hostsTriedMax: Number.POSITIVE_INFINITY, starts },
    gatePlacement(now, { event() {} }, root),
  );
  const reviewPool = decided.kind === 'remote'
    ? decided.hosts.flatMap(host => Array.from({ length: Math.max(0, starts[host] ?? 0) }, (_, index) => ({ host, index })))
    : [];
  const reviewRoom = reviewPool.sort((a, b) => a.index - b.index).map(row => row.host);
  const reviewCap = cap('review');
  const review = reviewCap === null ? reviewRoom : reviewRoom.slice(0, reviewCap);
  const judge = stage('judge', liveJudgeFleet(root, now).bodies);
  return { review, judge };
}

/** Every reviewer only waited for a free place until the time was over. Nothing broke: no server was unreachable and no review stopped in the middle. */
export const onlyWaited = (evidence: string): boolean => {
  const tries = [...evidence.matchAll(/ · [\w-]+=([\w-]+)/gu)].map(m => m[1]);
  return tries.length > 0 && tries.every(t => t === 'wait') && / · wait-expired(?: · |$)/u.test(evidence) && !/ · body-infra(?: · |$)/u.test(evidence);
};

export async function recoverFleet(root: string, now: number, stage: string, evidence: string) {
  const { recordFailure, submitFailure } = await import('../failure-inbox/index.js');
  const line = 'REVIEW fleet unavailable for ' + stage;
  const report = { by: 'REVIEW-LOOP', kind: 'loop' as const, ref: stage, evidence };
  // A placement refusal is one occurrence. The review-room check runs every hot tick, so a
  // still-open shortage is the same incident observed again — counting it minted FAIL-STRUCT-98F7731B2FC7D707F353.
  // The same holds for reviews that found all places taken: on 12-31 five of them («review cap 0») made the P0 cell FAIL-STRUCT-98F7731B2FC7D707F353-22561, which names no fault.
  if (stage === 'review' && (!evidence.startsWith('PR ') || onlyWaited(evidence))) {
    recordFailure(line, report, root, now, 'observe');
    return;
  }
  await submitFailure(line, report, root, now);
}

export function reviewFleet(root: string, now: number, waits: readonly {since:string}[] | null, blocked: number,
  room: typeof liveFleetRoom, free = 0) {
  const tick = read(join(butlerHome(root), 'last-tick.json'));
  const pending: Pending[] = Array.isArray(tick?.queue) ? tick.queue : [];
  const review = pressure(waits ?? [], now), judge = pressure(pending, now);
  const hot = (stage: string, age: number) => age > 0 && age > opsNumber('judge-butler-shards.yaml#' + stage + '_wait_target_min', root);
  const age = now - Date.parse(tick?.at);
  const overdue = hot('review', review), sign = hot('judge', judge) && tick?.level === 'live' && age >= 0 && age <= loadJudgeQueuePolicy().triageFreshMin * minute;
  let hosts: ReturnType<typeof room>, unavailable = '';
  try { hosts = waits?.length || sign ? room(root, now) : { review: [], judge: [] }; }
  catch { hosts = { review: [], judge: [] }; unavailable = 'Room lookup failed'; }
  const { hosts: reviewHosts, requested } = requestReviewBodies(root, now, waits?.length ?? null,
    review, overdue, free, hosts.review, unavailable);
  const r1 = requested > 0;
  if (!r1 && !sign) return;
  const available = [...hosts.judge];
  for (const h of reviewHosts) if (available.includes(h)) available.splice(available.indexOf(h), 1);

  const jobs: Goal[] = sign && Array.isArray(tick.fleetGoals) ? tick.fleetGoals : [];
  const family = (cell: string) => cell.split('-')[0]!;
  const why = 'Review ' + (waits?.length ?? 'unknown') + ' p50 ' + review + 'm, judge ' + pending.length + ' p50 ' + judge + 'm ' + unavailable;
  return { why, reviewHosts, r1, overdue, needsAct: sign || blocked > 0 || !hosts.review.length, async act() {
    mkdirSync(home(root), { recursive: true });
    if (sign) appendFileSync(join(home(root), 'fleet-results.jsonl'), JSON.stringify({ now, pending: pending.length }) + '\n');
    if (r1 && (!hosts.review.length || blocked)) await recoverFleet(root, now, 'review',
      why + ', Review room capacity: ' + (unavailable ? 'unavailable' : hosts.review.length) +
      ', requested bodies ' + requested + ', free slots ' + free + '. Blocked picks ' + blocked);
    // Device topics remain on the judge tick as evidence waits. Their presence alone does not
    // establish a fleet shortage; only independently eligible fleet goals can open that incident.
    if (!jobs.length) return 0;
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const ledger = store.list();
    // A queued job still needs a host. Running jobs and successful receipts do not.
    const covered = new Set(ledger.filter(j => j.status === 'running' ||
      (j.status === 'done' && j.result?.rc === 0)).map(j => j.key));
    const eligible = new Set(pending.filter(r => r.lane === 'butler' || r.lane === 'evidence').map(r => r.cell));
    const outstanding = jobs.filter(job => eligible.has(job.params.cell!) && ['sim-scene', 'e4-evidence'].includes(job.kind) &&
      !covered.has(launchKey(kinds.kinds.get(job.kind)!, job.params)));
    if (outstanding.length && !hosts.judge.length) await recoverFleet(root, now, 'judge',
      why + ', checked judge slots, registry, host tags and gate reserve. Outstanding goals ' + outstanding.length);
    if (!outstanding.length || !available.length) return 0;
    const busy = ledger.filter(j => j.params.review_fleet && !TERMINAL.has(j.status)).length;
    let launched = 0;
    const cap = Math.min(available.length, shardCount(pending.length)) - busy;
    if (cap <= 0) return 0;
    for (const job of outstanding.sort((a,b) => family(a.params.cell!).localeCompare(family(b.params.cell!)))) {
      if (launched >= cap) break;
      const result = submit(store, kinds, { kind: job.kind, by: BUTLER_SEAT,
        params: { ...job.params, review_fleet: '1', exclude_hq: '1' } }, now);
      if (!result.reused || result.requeued) launched++;
    }
    return launched;
  }};
}

export function fleetResult(root: string, now: number, ok: boolean) {
  appendFileSync(join(home(root), 'fleet-results.jsonl'), JSON.stringify({ now, ok }) + '\n');
}

export function reviewNumbers(root: string, now: number) {
  const tick = read(join(butlerHome(root), 'last-tick.json'));
  const queue: Pending[] | null = Array.isArray(tick?.queue) ? tick.queue : null;
  const recent = (at: number) => now >= at && now - at < hour;
  const signs: number[] | undefined = read(join(butlerHome(root), 'state.json'))?.signTimes;
  const results: boolean[] = [];
  const pending = queue ? [queue.length] : [];
  try {
    for (const line of readFileSync(join(home(root), 'fleet-results.jsonl'), 'utf8').trim().split('\n')) {
      const row = JSON.parse(line);
      if (!recent(row.now)) continue;
      if (typeof row.ok === 'boolean') results.push(row.ok);
      if (Number.isSafeInteger(row.pending)) pending.push(row.pending);
    }
  } catch { /* no review completions */ }
  for (const j of liveDeskStore(root).list()) if (j.params.review_fleet && recent(Date.parse(j.endedAt ?? '')))
    results.push(j.status === 'done' && j.result?.rc === 0);
  const kpi = read(join(home(root), 'review-loop.json'))?.kpi;
  return { judge_wait_p50_min: queue ? pressure(queue, now) : null, review_queue_depth: kpi?.review_queue_depth ?? null, review_wait_p50_min: kpi?.review_wait_p50_min ?? null, judge_pending: queue?.length ?? null,
    judge_pending_max: pending.length ? Math.max(...pending) : null,
    signs_per_hour: signs?.filter(recent).length ?? null,
    fleet_review_goals_success_ratio: results.length ? results.filter(Boolean).length / results.length : null };
}
