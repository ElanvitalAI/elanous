// SPOT-WARM-POOL-LEND-CLEAN-RETURN: a small pool of prepared spots, used like a pool of database connections. A job borrows a whole spot,
// and the spot goes back only after HQ saw that the job's processes, files and relay key are gone. Anything not confirmed = the spot is
// returned to the cloud and a new one is warmed.
// 세 얼굴: 관측 = spot-workers/pool.json ⊕ `spot-pool` rows in events.jsonl · 판단 근거 = the waiting work the fleet can start now ⊕ the day's
// money ⊕ the host's own answer · 수복과 인계 = not clean → dropped and replaced; work that cannot be saved → kept, with the reason, never lent.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OTHER_WORK } from './spot-retire-guard.js';
import type { WarmState } from './warm-pool-keeper.js';
import { withFleetLock, type SpotFacts, type SpotWorker } from './spot-workers.js';

export const LEND_STAGE = 'warm/lend';
/** Someone's work that never borrowed the spot (a hand over ssh). Waited for, then cleaned like any other. */
const STRAY = 'not borrowed', HQ_UNKNOWN = "HQ's build is unknown";

export interface LendPolicy { stale_hours: number; warm: number; idle_min: number; start_min: number; alert_min: number; step_timeout_s: number }
/** cleaning = borrowed by nobody and not proven clean yet (stuck = its unsaved work did not reach HQ, so it is kept and never lent) · dropped = never lent again, waits for its termination. */
export interface PoolRow { instanceId: string; state: 'clean' | 'lent' | 'cleaning' | 'dropped'; at: string; job?: string; sha?: string; why?: string; lose?: true; stuck?: string; firstHold?: string; seal?: string }
type Pool = Record<string, PoolRow>;
export interface PoolPorts {
  /** Waiting goals a hand could start now, and those a full stage or a missing brain holds back · null = unread */
  work(): { servable: number; blocked: number } | null;
  /** The borrower's own ledger · lost = its result never came back · none = no such job · null = unread */
  job(id: string): 'running' | 'ended' | 'lost' | 'none' | null;
  /** Any work on the spot, from every ledger · null = unread */
  busy(host: string): boolean | null;
  /** HQ's installed build · null = unknown, so nothing is lent */
  wantSha(): string | null;
  /** Commit time (epoch seconds) · null = unknown */
  commitAt(sha: string): number | null;
  /** Each host step answers null when the host did not. */
  stop(host: string): Promise<number | null>;
  /** Copies unsaved work to HQ · a reason = it is not safe to delete anything yet */
  save(host: string): Promise<string | null>;
  /** true only when the relay key is dead in HQ's ledger and its copy is off the host */
  revoke(host: string): Promise<boolean>;
  /** The build that runs there */
  build(host: string): Promise<string | null>;
  /** No seal given = the first look at a fresh spot, and its answer carries the seal of what the spot remembered. */
  clean(host: string, seal?: string): Promise<{ left: number; keys: number; seal?: string } | null>;
  issue(host: string): Promise<boolean>;
  retire(host: string): Promise<void>;
  /** A kept spot costs money and holds work nobody has: someone has to look. */
  alert(host: string, why: string): void;
  /** Takes the spot out of the pool for good: from now on it serves checks, and no fleet job */
  checks(host: string, why: string): boolean;
}
type Root = { root: string };
type Keeper = Root & { now: Date; event(row: Record<string, unknown>): void };

const file = (root: string) => join(root, 'spot-workers', 'pool.json');
function readPool(root: string): Pool {
  return existsSync(file(root)) ? JSON.parse(readFileSync(file(root), 'utf8')) as Pool : {};   // a damaged file throws: nothing is lent
}
function change<T>(d: Root, fn: (pool: Pool) => T): T {
  return withFleetLock(d, () => {
    const pool = readPool(d.root), out = fn(pool), tmp = `${file(d.root)}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(pool, null, 1)}\n`); renameSync(tmp, file(d.root));
    return out;
  });
}
const member = (w: SpotWorker): boolean => w.stage === LEND_STAGE && w.market === 'spot' && !w.fixed && !w.endedAt;
const workersOf = (root: string): SpotWorker[] => {
  const path = join(root, 'spot-workers', 'fleet.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { workers: SpotWorker[] }).workers : [];
};
const rowOf = (pool: Pool, w: SpotWorker): PoolRow | undefined => pool[w.host]?.instanceId === w.instanceId ? pool[w.host] : undefined;

/** Waiting work never keeps a dropped spot: it may not take that work. */
export const poolDropped = (root: string, w: SpotWorker): boolean => w.stage === LEND_STAGE && rowOf(readPool(root), w)?.state === 'dropped';

/** The one rule for an old spot, pooled or not: it takes no new work, ends what it has, and is replaced. It is never updated in place, for a
 *  running spot cannot reach the source bucket. A build HQ cannot date is old. */
export function spotStale(sha: string | null | undefined, hq: string, commitAt: (sha: string) => number | null, staleHours: number): string | null {
  if (sha === hq) return null;
  const mine = sha ? commitAt(sha) : null, now = commitAt(hq);
  if (mine !== null && now !== null && now - mine <= staleHours * 3600) return null;
  return mine === null || now === null ? `build ${sha?.slice(0, 12) ?? 'unknown'} cannot be dated` : `build ${sha!.slice(0, 12)} is ${Math.round((now - mine) / 3600)} h behind HQ's`;
}

/** Why this host takes no job now · null = it does, or it is no pool spot. `job` borrows it: one job at a time, decided under the lock. */
export function borrow(d: Root & { now: Date; event?(row: Record<string, unknown>): void }, host: string, stale: (sha?: string) => string | null, job?: string): string | null {
  const look = (pool: Pool): string | null => {
    const w = workersOf(d.root).filter(x => x.host === host).at(-1);
    if (w?.stage !== LEND_STAGE) return null;
    if (!member(w)) return 'the warm spot has left';   // the caller's list of hosts can be older than this ledger
    if (w.state !== 'ready' || w.notice) return `the warm spot is ${w.notice ? 'being reclaimed' : w.state}`;
    const row = rowOf(pool, w);
    if (job && row?.state === 'lent' && row.job === job) return null;   // the same batch tries its launch again
    if (row?.state !== 'clean' || !row.seal) return row?.job && row.state === 'lent' ? `the warm spot is lent to ${row.job}` : `the warm spot is not proven clean (${row?.state === 'clean' ? 'no seal' : row?.state ?? 'new'})`;
    const old = stale(row.sha);
    if (old) return `the warm spot is not lent: ${old}`;
    if (job) { pool[host] = { ...row, state: 'lent', job, at: d.now.toISOString() }; d.event?.({ kind: 'spot-pool', act: 'lend', host, job, idleS: Math.round((+d.now - Date.parse(row.at)) / 1000) }); }
    return null;
  };
  return job ? change(d, look) : look(readPool(d.root));
}

/** The pool's hosts · open = proven clean and waiting for a job now. */
export const poolSpots = (d: Root): Array<{ host: string; open: boolean }> => {
  const pool = readPool(d.root);
  return workersOf(d.root).filter(w => w.stage === LEND_STAGE && member(w)).map(w => ({ host: w.host, open: w.state === 'ready' && !w.notice && rowOf(pool, w)?.state === 'clean' && Boolean(rowOf(pool, w)?.seal) }));
};

/** How many to keep warm. Only work that can start now asks for one: a full stage downstream would leave it idle and billing. */
export function wantWarm(work: ReturnType<PoolPorts['work']>, money: string | null, p: Pick<LendPolicy, 'warm'>): { want: number; why: string } {
  if (!p.warm) return { want: 0, why: 'the pool is set to 0' };
  if (!work) return { want: 0, why: 'the waiting work could not be read' };
  if (!work.servable) return { want: 0, why: work.blocked ? `${work.blocked} waiting, none can start now` : 'no waiting work' };
  if (money) return { want: 0, why: money };
  return { want: Math.min(p.warm, work.servable), why: `${work.servable} waiting work can start` };
}

/** Pool spots stay out of every other reservation and retirement; the plan asks for what is lent plus what should be warm. */
export function reservePool(d: Keeper, facts: SpotFacts, workers: readonly SpotWorker[], work: ReturnType<PoolPorts['work']>, money: string | null, p: LendPolicy): void {
  const pool = readPool(d.root), mine = workers.filter(w => member(w) && !['failed', 'retired', 'gone', 'draining'].includes(w.state) && !w.notice && rowOf(pool, w)?.state !== 'dropped');
  const { want, why } = wantWarm(work, money, p);
  const out = mine.filter(w => rowOf(pool, w)?.state === 'lent').length;
  const stuck = mine.filter(w => rowOf(pool, w)?.stuck).length;   // it takes no job, so it does not fill a warm place
  const workersWanted = stuck + Math.max(mine.length - stuck, out + want);
  if (want || mine.length) d.event({ kind: 'spot-pool', act: 'want', want, why, have: mine.length, lent: out });
  if (!workersWanted) return;
  const warm: WarmState = facts.warm ?? { at: +d.now, expires: +d.now, target: {}, held: {}, hits: {}, restore: [], retire: [], warm: {} };
  for (const w of mine) warm.held[w.host] = LEND_STAGE;
  warm.target[LEND_STAGE] = workersWanted;
  facts.warm = warm;
  const demand = facts.demand;
  if (!demand?.plan || demand.hold) return;   // held rows above stay protected; nothing new is asked for
  demand.stageLocal = true;
  demand.why += ` · pool ${out} lent + ${want} warm (${why})`;
  demand.plan.push({ stage: LEND_STAGE, workers: workersWanted, forecast: workersWanted, servable: workersWanted });
  demand.extra += workersWanted;
}

/** One pass over the pool: finished loans are cleaned and put back, idle spots without work to wait for are returned to the cloud. */
export async function keepPool(d: Keeper, p: LendPolicy, ports: PoolPorts): Promise<Record<string, string>> {
  const workers = workersOf(d.root).filter(w => member(w) && w.state === 'ready' && !w.notice);
  const age = (r: PoolRow) => (+d.now - Date.parse(r.at)) / 60_000;
  const sha = ports.wantSha(), work = ports.work();
  const said: Record<string, string> = {};
  // LENT-SPOT-PROVES-FIRST: the proof has an end. Work that never borrowed the spot can keep it busy for good; then it serves checks.
  const toChecks = (w: SpotWorker, why: string): void => {
    if (!ports.checks(w.host, why)) return;
    change(d, pool => { delete pool[w.host]; });
    said[w.host] = `checks only: ${why}`;
    d.event({ kind: 'spot-pool', act: 'to-checks', host: w.host, why });
  };
  const foreign: SpotWorker[] = [];
  // The decision is written under the lock, so a loan that came first wins; the slow host steps run after it.
  const due = change(d, pool => {
    for (const host of Object.keys(pool)) if (!workersOf(d.root).some(w => w.host === host && w.instanceId === pool[host]!.instanceId && !w.endedAt)) delete pool[host];
    let spare = Object.values(pool).filter(r => r.state === 'clean' && r.seal).length - wantWarm(work, null, p).want;
    return workers.filter(w => {
      const at = d.now.toISOString(), old = rowOf(pool, w), busy = ports.busy(w.host);
      const set = (r: Omit<PoolRow, 'instanceId' | 'at'>) => { pool[w.host] = { instanceId: w.instanceId!, at, ...r }; return true; };
      if (!w.instanceId) return false;
      if (!old) return busy === false && set({ state: 'cleaning' });
      if (old.state === 'dropped' || old.state === 'cleaning') return true;
      if (old.state === 'lent') {
        const job = old.job === STRAY ? busy === false ? 'ended' : null : ports.job(old.job!);
        if (!job && old.job === STRAY && age(old) >= p.alert_min) foreign.push(w);   // clean, then taken by work that never borrowed it, for good
        if (!job || job === 'running' || (job === 'none' && age(old) < p.start_min)) return false;
        return set({ state: 'cleaning', job: old.job, seal: old.seal, ...(job === 'lost' ? { lose: true as const } : {}) });
      }
      if (busy) { set({ state: 'lent', job: STRAY, sha: old.sha, seal: old.seal }); return false; }
      if (!old.seal && busy === false) return set({ state: 'dropped', why: 'HQ has no seal of what the spot was before its first job' });
      const behind = sha && spotStale(old.sha, sha, ports.commitAt, p.stale_hours);
      if (behind && busy === false) return set({ state: 'dropped', why: behind });
      if (busy === false && spare > 0 && age(old) >= p.idle_min) { spare--; return set({ state: 'dropped', why: `idle ${Math.floor(age(old))} min` }); }
      return false;
    }).map(w => ({ host: w.host, row: { ...pool[w.host]! } }));
  });
  const readyMin = (w: SpotWorker) => (+d.now - Date.parse(w.onboardedAt ?? w.stateAt)) / 60_000, rows = readPool(d.root);
  for (const w of workers) if (w.instanceId && !rowOf(rows, w) && readyMin(w) >= p.start_min)
    toChecks(w, `not proven clean ${Math.floor(readyMin(w))} min after it was ready: ${ports.busy(w.host) === null ? 'its work could not be read' : 'other work ran on it all the time'}`);
  for (const w of foreign) toChecks(w, `work that did not borrow it has run for ${Math.floor(age(rows[w.host]!))} min`);
  await Promise.all(due.map(async ({ host, row }) => {
    let why = row.state === 'dropped' ? row.why! : '';
    if (row.state === 'cleaning') {
      const r: Prepared = await prepare(host, row, sha, p, ports).catch(e => ({ bad: `a step failed: ${String(e).slice(0, 120)}` }));
      if ('wait' in r) {
        change(d, pool => {
          const current = pool[host];
          if (current?.instanceId !== row.instanceId) return;
          const first = current.firstHold ?? r.wait;
          current.firstHold = first;
          current.stuck = first === r.wait ? r.wait : `${r.wait}; previously: ${first}`;
        });
        const w = workers.find(x => x.host === host);
        // Every wait ends but one: work of the last job that HQ has no copy of. A first proof has nothing to save, so it has the short end.
        if (w && age(row) >= (row.job ? p.alert_min : p.start_min) && (!row.job || r.wait === HQ_UNKNOWN || r.wait.startsWith(OTHER_WORK))) { toChecks(w, `not proven clean for ${Math.floor(age(row))} min: ${r.wait}`); return; }
        said[host] = `kept: ${r.wait}`;
        d.event({ kind: 'spot-pool', act: 'wait', host, job: row.job, why: r.wait });
        if (age(row) >= p.alert_min) ports.alert(host, `kept ${Math.floor(age(row))} min and still billed: ${r.wait}`);
        return;
      }
      why = 'bad' in r ? r.bad : '';
      change(d, pool => {
        const now = pool[host];
        if (now?.instanceId !== row.instanceId) return;
        pool[host] = why ? { ...row, stuck: undefined, state: 'dropped', at: d.now.toISOString(), why } : { instanceId: row.instanceId, state: 'clean', at: d.now.toISOString(), ...('sha' in r ? r : {}) };
      });
      if (!why) { said[host] = 'clean'; d.event({ kind: 'spot-pool', act: row.job ? 'return' : 'warm', host, job: row.job, sha: 'sha' in r ? r.sha : undefined }); return; }
    }
    said[host] = `dropped: ${why}`;
    d.event({ kind: 'spot-pool', act: 'drop', host, job: row.job, why });
    await ports.retire(host).catch(e => d.event({ kind: 'spot-pool', act: 'drop-retry', host, why: String(e).slice(0, 200) }));
  }));
  return said;
}

type Prepared = { wait: string } | { bad: string } | { sha: string; seal: string };
async function prepare(host: string, row: PoolRow, hq: string | null, p: LendPolicy, ports: PoolPorts): Promise<Prepared> {
  if (row.job) {
    // The last job's processes were ended at the first look. What runs since then is someone else's, and `stop` would end that too: it was
    // called on every pass, so a body started there by another hand was gone within minutes (12-24 10:16).
    if (row.stuck) { const still = await ports.save(host); if (still) return { wait: still }; }
    // Stop first: a running process could still write. Then save: nothing is deleted, here or by the cloud, before HQ has a copy.
    const running = await ports.stop(host);
    const unsaved = await ports.save(host);
    if (unsaved) return { wait: unsaved };
    if (running !== 0) return { bad: running === null ? 'the host did not say whether the last job still runs' : `${running} process(es) of the last job still run` };
  }
  if (!hq) return { wait: HQ_UNKNOWN };   // after the save: a spot whose work HQ has no copy of never goes on as «HQ unknown»
  if (row.lose) return { bad: 'the last job was lost, so its state is unknown' };
  if (!await ports.revoke(host)) return { bad: 'the relay key of the last job is not confirmed dead' };
  const sha = await ports.build(host), behind = spotStale(sha, hq, ports.commitAt, p.stale_hours);
  if (!sha || behind) return { bad: behind ?? 'the build could not be read' };
  if (row.job && !row.seal) return { bad: 'HQ has no seal of what the spot was before its first job' };
  const seen = await ports.clean(host, row.job ? row.seal : undefined), seal = row.job ? row.seal : seen?.seal;
  if (!seen || seen.left !== 0 || seen.keys !== 0) return { bad: seen ? `${seen.left} file(s) and ${seen.keys} key(s) of the last job are still there` : 'the host did not confirm the cleaning' };
  if (!seal) return { bad: 'the spot gave no seal' };
  return await ports.issue(host) ? { sha, seal } : { bad: 'no new relay key' };
}
