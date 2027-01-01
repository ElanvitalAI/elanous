import { parse } from 'yaml';
import type { CheckpointRow } from '../kit/fleet-conductor/spot-checkpoint-hq.js';
import type { GoalRow } from '../kit/fleet-conductor/graph-nodes.js';
import { existsSync, readdirSync, rmSync, statSync, watch, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
export type SpotSignal = 'park' | 'rebalance' | 'interrupt';
/** `until` = the drain ends by itself then (advice the machine passed on). */
type Drain = { voluntary?: true; /** HQ's own word, repeated by a listener that takes it for the cloud's */ own?: true; host: string; signal: SpotSignal; at: number; time: string; until?: number };
const path = (root: string, host: string) => join(root, 'spot-park', host + '.json');
export function watchSpotDrain(root: string, host: string, abort: () => void) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw Error('Invalid spot host');
  const dir = join(root, 'spot-park');
  mkdirSync(dir, { recursive: true });
  const check = () => { if (spotDrain(root, host)?.signal === 'interrupt') abort(); };
  const watcher = watch(dir, { persistent: false }, check);
  watcher.on('error', abort);
  check();
  return () => watcher.close();
}
export function spotDrain(root: string, host: string, now = Date.now()): Drain | null {
  const row = lastDrain(root, host);
  return row?.until !== undefined && row.until <= now ? null : row;
}
function lastDrain(root: string, host: string): Drain | null {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) return null;
  try { return JSON.parse(readFileSync(path(root, host), 'utf8')); } catch { return null; }
}
function writeDrain(root: string, row: Drain): void {
  mkdirSync(join(root, 'spot-park'), { recursive: true });
  const file = path(root, row.host), tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(row));
  renameSync(tmp, file);
}
/** SPOT-KEY-CARRIES-NOTICE: the cloud advised that this machine may be taken back. It gets no new work until then, its running work stays,
 *  and the registry is not touched. The time runs from the first word of it: only advice with a newer time of the cloud starts anew. It never replaces a reclaim. */
export function adviseLeaving(root: string, host: string, time: string, now: number, until: number): void {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw Error('Invalid spot host');
  const prev = lastDrain(root, host);
  if (prev && (prev.until === undefined || Date.parse(time) <= Date.parse(prev.time))) return;
  writeDrain(root, { host, signal: 'rebalance', at: now, time, until });
}
/** SPOT-KEY-CARRIES-NOTICE: the machine itself said that it is taken back. A hint, not a fact: until this time HQ asks the cloud about it. */
const saidDir = (root: string) => join(root, 'spot-park', 'said');
export function sayLeaving(root: string, host: string, until: number): void {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw Error('Invalid spot host');
  mkdirSync(saidDir(root), { recursive: true });
  const file = join(saidDir(root), host), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, String(until));
  renameSync(tmp, file);
}
export function saidLeaving(root: string, now: number): string[] {
  if (!existsSync(saidDir(root))) return [];
  return readdirSync(saidDir(root)).filter(f => {
    if (f.endsWith('.tmp')) return false;
    let until = 0;
    try { until = Number(readFileSync(join(saidDir(root), f), 'utf8')); } catch { return false; }
    if (until > now) return true;
    rmSync(join(saidDir(root), f), { force: true });
    return false;
  });
}
// A warning never cancels a lease, and a delayed warning cannot downgrade an interruption.
export function acceptSpotSignal(root: string, host: string, signal: SpotSignal, time: string, now: number,
  reserve: (host: string, reason: string) => void, interrupt: (row: Drain) => void, voluntary = false) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host) || !Number.isFinite(Date.parse(time))) throw Error('Invalid spot notice');
  const prev = spotDrain(root, host);
  if (prev?.signal === 'interrupt' && signal !== 'interrupt') return;
  const row: Drain = prev?.signal === signal && prev.until === undefined && (!prev.voluntary || voluntary) ? prev
    : { host, signal, at: now, time, ...(voluntary ? { voluntary: true } : prev?.voluntary && prev.signal === signal && prev.time === time ? { own: true } : {}) };
  writeDrain(root, row);
  // Publish the safety fact before fallible registry maintenance. A failed reservation is
  // retried by the watcher, but must never leave a preempting host eligible meanwhile.
  if (signal === 'interrupt') interrupt(row);
  reserve(host, `HEAL draining: ${signal} ${time}`);
}
/** HQ empties a server that no cloud takes back (BODY-PARKS-AND-FREES-ITS-SEAT). Until `until` its bodies are told to stop, like on a notice; if HQ
 *  dies meanwhile that ends by itself. The cloud's own word stays, and replaces this one. False = the cloud has said it already. */
export function parkServerFrom(root: string, host: string, goneBy: string, now: number, until: number): boolean {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw Error('Invalid host');
  const prev = spotDrain(root, host, now);
  if (prev?.signal === 'interrupt' && prev.until === undefined) return false;
  writeDrain(root, { host, signal: 'interrupt', at: now, time: goneBy, until });
  return true;
}
/** The bodies have moved: the server stays closed to new work, and what still runs there ends as always. */
export function parkedServer(root: string, host: string, now: number): void {
  const prev = lastDrain(root, host);
  if (prev?.signal === 'interrupt' && prev.until !== undefined) writeDrain(root, { host, signal: 'park', at: now, time: new Date(now).toISOString() });
}
/** The guardian took its own «park» back: the machine gets work again. The cloud's word stays. */
export function endPark(root: string, host: string): void {
  if (lastDrain(root, host)?.signal === 'park') rmSync(path(root, host), { force: true });
}
/** HQ's own word that a spot leaves, when the spot stayed after all and nobody has tried again for `quietMs`. The word shut it to new work for good:
 *  on 12-25 two of 20 spots had stood so for 28 hours, paid and empty. Every try writes the file, so its time is the last one. The cloud's word stays. */
export function endStaleLeave(root: string, host: string, now: number, quietMs: number): boolean {
  const row = lastDrain(root, host);
  if (row?.signal !== 'interrupt' || !row.voluntary && !row.own || row.until !== undefined) return false;
  try {
    if (now - Math.max(row.at, statSync(path(root, host)).mtimeMs) < quietMs) return false;
    rmSync(path(root, host));
    return true;
  } catch { return false; }
}
export interface HealSpotDeps {
  goingAwayDir?: string;
  reserve?: (host: string, reason: string) => void;
  now?: () => number;
  provider?: 'aws' | 'gcp';
}
export async function healSpot(root: string, host: string, signal: SpotSignal, time: string, deps: HealSpotDeps = {}) {
  const provider = deps.provider ?? 'aws';
  const { writeHost } = await import('../resource-ledger/host-registry.js');
  const { liveDeps, writeGoingAway } = await import('../res-graphs/spot-workers.js');
  acceptSpotSignal(root, host, signal, time, (deps.now ?? Date.now)(), deps.reserve ?? ((host, reason) => {
    const plan = writeHost({ host, reason, op: 'set', by: 'GUARDIAN', health: 'degraded' });
    if (!['applied', 'noop'].includes(plan.result)) throw Error(plan.why);
  }), row => {
    const dir = deps.goingAwayDir ?? (() => { const d = liveDeps(); return join(d.root, d.policy.goingAway.dir); })();
    writeGoingAway(dir, { schema: 1, host, reason: 'spot-preempt', source: provider === 'gcp' ? 'gcp-metadata' : 'aws-instance-action',
      noticeAt: new Date(row.at).toISOString(), goneBy: time, provider, writer: 'guardian.spot-watch' });
  });
  if (signal === 'interrupt' && !await drainSpotJobs(root, host, (deps.now ?? Date.now)())) throw Error('Spot handoff pending');
}

// Synchronous review bodies and train runners live outside the desk. Keep a durable
// attempt on HQ until their owner has consumed the signal or returned a result.
export function trackSpotBody(root: string, host: string, work: object) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw Error('Invalid spot host');
  const dir = join(root, 'spot-park', host + '.active');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, crypto.randomUUID());
  writeFileSync(file + '.tmp', JSON.stringify({ host, ...work, pid: process.pid }));
  renameSync(file + '.tmp', file);
  return () => rmSync(file, { force: true });
}
function handoffBodies(root: string, host: string) {
  const dir = join(root, 'spot-park', host + '.active');
  if (!existsSync(dir)) return false;
  let active = false;
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.tmp')) continue;
    const file = join(dir, name);
    try {
      const work = JSON.parse(readFileSync(file, 'utf8'));
      try { process.kill(work.pid, 0); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') { rmSync(file, { force: true }); continue; }
      }
      active = true;
      const receipt = join(root, 'spot-park', name + '.partial.json');
      writeFileSync(receipt, JSON.stringify({ ...work, outcome: 'infra-retry', partial: true }), { flag: 'wx' });
    } catch (e) {
      if (!['ENOENT', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
  }
  return active;
}

/** The checks, reviews and train runs on a server that is taken back: told to stop, and back in line for another server. True = a body still ends. */
export function handDeskJobs(root: string, host: string, now: number): boolean {
  const active = handoffBodies(root, host);
  (require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js')).interruptSpotJobs(root, host, now);
  return active;
}
const ENDED: readonly string[] = ['done', 'failed', 'carded'];
// A refill has the ledger's turn for up to a minute. The last harvest stands in line for it: a server that was ordered away is asked only a few times, and then it goes.
const LAST_HARVEST_WAIT_MS = 90_000; // not-policy: as long as a revival waits, longer than any one step held the turn on 12-30 (67 s)
/** The ask after which a server that was ordered away goes, whatever the answer is. */
export const FINAL_HARVEST_WAIT_MS = 240_000; // not-policy: nearly three times the longest turn seen on 12-30 (85 s)
// HQ owns the retry and receipt. Never wait for the next dispatch or minute pull.
export async function drainSpotJobs(root: string, host: string, now: number,
  conductor?: import('../kit/fleet-conductor/graph-nodes.js').ConductorDeps, waitMs = LAST_HARVEST_WAIT_MS) {
  if (spotDrain(root, host)?.signal !== 'interrupt') return false;
  const active = handDeskJobs(root, host, now);
  const fleet = await import('../kit/fleet-conductor/graph-nodes.js');
  const dir = conductor?.dir ?? join(root, 'loop-agents', 'fleet-conductor');
  const state = fleet.ledgerReadState({ dir });
  if (state !== 'ok') return !active && state === 'absent';
  // A card waits for a person, not for this machine: its commits go to HQ when the machine is asked before it is deleted (12-24: one card held a spot for a day).
  // A goal that ended is the same: nobody ships it any more (12-29: three spots stayed 12 hours for goals that were done days before).
  const busy = () => {
    const ledger = fleet.readLedger({ dir });
    return Object.values(ledger.batches).some(b => b.host === host && b.state === 'placed')
      || Object.values(ledger.goals).some(g => g.ship?.host === host && !g.ship.pr && (g.status === 'ship' || g.cls === 'hq-ship' && !ENDED.includes(g.status)))
      || Object.values(ledger.pregates).some(r => r.host === host && r.state === 'running');
  };
  if (!busy()) return !active;
  const d = conductor ?? fleet.liveDeps({ runId: crypto.randomUUID(), input: { vars: { stateRoot: root } } });
  const got = await fleet.writeInTurn(d, waitMs, () => {
    const mine = fleet.atTurn(d);
    fleet.nodeHarvest(mine, host);
    if (busy()) fleet.nodeCheckpoint(mine, host, true);
    return !active && !busy();
  });
  if (!got.ok) debug.log('fleet', 'last-harvest-busy', { host, holder: got.holder, waitedMs: waitMs }, { level: 'warn' });
  return got.ok && got.value;
}
export function spotSafety(rows: Record<string, CheckpointRow>, goals: Record<string, GoalRow>,
  drain?: (host: string) => Drain | null, bundles: Record<string, string[]> =
    parse(readFileSync(join(import.meta.dir, '../../graphs/policies/spot-checkpoint.yaml'), 'utf8')).bundles) {
  const proven = new Set(['fleet-goal', 'mission', 'pregate', 'test-shard', 'review', 'judge']);
  const flags = Object.entries(bundles).map(([id, kinds]) => ({ id, kinds, spot_safe: kinds.length > 0 && kinds.every(k => proven.has(k)) }));
  const park: number[] = [], resume: number[] = [];
  for (const r of Object.values(rows)) {
    const notice = drain?.(r.host);
    if (notice?.signal !== 'interrupt' || !r.reason?.startsWith('interruption-notice')) continue;
    park.push(Math.max(0, Date.parse(r.at) - notice.at));
    const next = goals[r.goal]?.resumedFrom;
    if (next?.head === r.head) resume.push(Date.parse(next.at) - Date.parse(r.at));
  }
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.ceil(xs.length / 2) - 1] ?? null;
  return { bundles: flags, spot_safe_share: flags.length ? flags.filter(x => x.spot_safe).length / flags.length : null,
    park_p50_ms: median(park), resume_p50_ms: median(resume) };
}
