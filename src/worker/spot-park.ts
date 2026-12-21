import { parse } from 'yaml';
import type { CheckpointRow } from '../kit/fleet-conductor/spot-checkpoint-hq.js';
import type { GoalRow } from '../kit/fleet-conductor/graph-nodes.js';
import { existsSync, readdirSync, rmSync, watch, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export type SpotSignal = 'park' | 'rebalance' | 'interrupt';
type Drain = { voluntary?: true; host: string; signal: SpotSignal; at: number; time: string };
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
export function spotDrain(root: string, host: string): Drain | null {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) return null;
  try { return JSON.parse(readFileSync(path(root, host), 'utf8')); } catch { return null; }
}
// A warning never cancels a lease, and a delayed warning cannot downgrade an interruption.
export function acceptSpotSignal(root: string, host: string, signal: SpotSignal, time: string, now: number,
  reserve: (host: string, reason: string) => void, interrupt: (row: Drain) => void, voluntary = false) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host) || !Number.isFinite(Date.parse(time))) throw Error('Invalid spot notice');
  const prev = spotDrain(root, host);
  if (prev?.signal === 'interrupt' && signal !== 'interrupt') return;
  const row: Drain = prev?.signal === signal && (!prev.voluntary || voluntary) ? prev
    : { host, signal, at: now, time, ...(voluntary ? { voluntary: true } : {}) };
  mkdirSync(join(root, 'spot-park'), { recursive: true });
  const file = path(root, host);
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(row));
  renameSync(tmp, file);
  // Publish the safety fact before fallible registry maintenance. A failed reservation is
  // retried by the watcher, but must never leave a preempting host eligible meanwhile.
  if (signal === 'interrupt') interrupt(row);
  reserve(host, `HEAL draining: ${signal} ${time}`);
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

// HQ owns the retry and receipt. Never wait for the next dispatch or minute pull.
export async function drainSpotJobs(root: string, host: string, now: number,
  conductor?: import('../kit/fleet-conductor/graph-nodes.js').ConductorDeps) {
  if (spotDrain(root, host)?.signal !== 'interrupt') return false;
  const active = handoffBodies(root, host);
  const { interruptSpotJobs } = await import('../kit/gate-desk/live.js');
  interruptSpotJobs(root, host, now);
  const fleet = await import('../kit/fleet-conductor/graph-nodes.js');
  const dir = conductor?.dir ?? join(root, 'loop-agents', 'fleet-conductor');
  const state = fleet.ledgerReadState({ dir });
  if (state !== 'ok') return !active && state === 'absent';
  const busy = () => {
    const ledger = fleet.readLedger({ dir });
    return Object.values(ledger.batches).some(b => b.host === host && b.state === 'placed')
      || Object.values(ledger.goals).some(g => g.ship?.host === host && !g.ship.pr && (g.status === 'ship' || g.cls === 'hq-ship'))
      || Object.values(ledger.pregates).some(r => r.host === host && r.state === 'running');
  };
  if (!busy()) return !active;
  const d = conductor ?? fleet.liveDeps({ runId: crypto.randomUUID(), input: { vars: { stateRoot: root } } });
  if (!fleet.takeLock(d).ok) return false;
  try {
    fleet.nodeHarvest(d, host);
    if (busy()) fleet.nodeCheckpoint(d, host, true);
    return !active && !busy();
  } finally { fleet.releaseLock(d); }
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
