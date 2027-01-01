// DESK-RETIRED-HOST-JOB-REAP (P0 · 구조 수리) — lifecycle-aware reap for detached remoteRun jobs.
// Faces: observe = world registry ⊕ machine-lifecycle/ledger.jsonl ⊕ spot fleet ⊕ hq-network.json ⊕ job.remoteRun.lastConfirmedAt ·
//        judge = hostRetirementReason (C1 · E4 lease match) ⊕ isRemoteOverdue (C2 confirmed-poll reset) ⊕ isHqNetworkCut (E2) ·
//        heal = interruptAttempt (requeue + avoid_hosts + partial receipt + slot freed · maxAttempts → failed E6) or one HQ incident.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { isJobOverrun } from '../../nexus/supervisor/reaper.js';
import { hostActorId } from '../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { readRoomLedgerView } from '../../resource-ledger/room-view.js';
import { finishWorld } from '../../resource-ledger/world-registry.js';
import { hqNetworkDegraded } from '../resource-facts/availability.js';
import type { Job, JobKinds } from './index.js';

export const DESK_HQ_NETWORK_CUT = 'desk-hq-network-cut';
export interface RemoteHostLifecycle { readonly status: 'active' | 'retired'; readonly leaseId?: string; readonly activeSinceMs?: number; readonly retiredAtMs?: number; readonly retiredLeases?: ReadonlySet<string>; readonly reason?: string }
export interface RemoteHostFacts { readonly hosts: ReadonlyMap<string, RemoteHostLifecycle>; readonly hqNetworkCut?: boolean }
type MutableHost = { status: 'active' | 'retired'; leaseId?: string; activeSinceMs?: number; retiredAtMs?: number; retiredLeases: Set<string>; reason?: string };
const entryOf = (m: Map<string, MutableHost>, k: string, s: 'active' | 'retired') => m.get(k) ?? (() => { const e: MutableHost = { status: s, retiredLeases: new Set() }; m.set(k, e); return e; })();
const leaseFromMeta = (meta: Readonly<Record<string, unknown>>): string | undefined => {
  for (const k of ['leaseId', 'lease_id', 'instanceId', 'instance_id'] as const) if (typeof meta[k] === 'string' && meta[k].trim()) return meta[k].trim();
  return /\bservice lease (\S+)\b/u.exec(typeof meta.registryReason === 'string' ? meta.registryReason : '')?.[1];
};

/** Fail-closed (E3): returns null when the world registry ledger is missing, empty, unreadable, or yields zero folded actors. */
export function readRemoteHostFacts(stateRoot: string, nowMs: number, opts: { readonly ledgerPath?: string; readonly seatState?: string | null } = {}): RemoteHostFacts | null {
  const ledgerPath = opts.ledgerPath ?? resourceLedgerPath(stateRoot);
  try {
    if (!existsSync(ledgerPath)) return null;
    const st = statSync(ledgerPath);
    if (!st.isFile() || st.size === 0) return null;
    const view = readRoomLedgerView(ledgerPath);
    if (view.worldFold.m.size === 0) return null;
    const hosts = new Map<string, MutableHost>(), active = new Set<string>();
    for (const a of finishWorld(view.worldFold, new Date(nowMs)).actors) {
      if ((a.kind !== 'host' && a.kind !== 'vm') || !a.registered || !a.host || a.id !== hostActorId(a.kind, a.host)) continue;
      const key = a.host.toLowerCase(), leaseId = leaseFromMeta(a.meta), atMs = Date.parse(a.updatedAt);
      const retired = a.declaredState === 'off' || a.meta.registryState === 'retired' || a.meta.registryState === 'removed' || a.meta.registryHealth === 'retired';
      const e = entryOf(hosts, key, retired ? 'retired' : 'active');
      if (!retired) {
        active.add(key); e.status = 'active';
        if (leaseId) e.leaseId = leaseId;
        if (Number.isFinite(atMs)) e.activeSinceMs = Math.max(e.activeSinceMs ?? -Infinity, atMs);
      } else {
        if (!active.has(key)) e.status = 'retired';
        if (leaseId) { e.retiredLeases.add(leaseId); if (e.status === 'retired' && !e.leaseId) e.leaseId = leaseId; }
        if (Number.isFinite(atMs)) e.retiredAtMs = Math.max(e.retiredAtMs ?? -Infinity, atMs);
        e.reason = `world-registry:${String(a.meta.registryState ?? 'retired')}`;
      }
    }
    try {
      const { prodInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
      const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
      const seatState = opts.seatState !== undefined ? opts.seatState : (process.env.ELANOUS_SEAT_STATE ?? (stateRoot === prodInstanceRoot() ? seatStateRoot() : null));
      if (seatState) {
        const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
        const { loadFleet } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
        for (const w of loadFleet(resRoot(seatState)).workers) {
          const key = w.host.toLowerCase(), leaseId = w.instanceId || undefined, gone = w.state === 'gone' || w.state === 'retired';
          if (!gone && w.state !== 'failed' && !w.endedAt) {
            const e = entryOf(hosts, key, 'active'); if (leaseId && e.status === 'active') e.leaseId = leaseId;
          } else if (gone) {
            const e = entryOf(hosts, key, 'retired'), atMs = Date.parse(w.endedAt ?? w.stateAt ?? '');
            if (leaseId) e.retiredLeases.add(leaseId);
            if (Number.isFinite(atMs)) e.retiredAtMs = Math.max(e.retiredAtMs ?? -Infinity, atMs);
            if (!e.reason) e.reason = `spot-fleet:${w.state}`;
          }
        }
      }
    } catch { /* optional spot fleet */ }
    const mlPath = join(stateRoot, 'machine-lifecycle', 'ledger.jsonl');
    if (existsSync(mlPath)) try {
      for (const line of readFileSync(mlPath, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        let row: Record<string, unknown>; try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (typeof row.old !== 'string' || !row.old || row.outcome !== 'ok' || (row.step !== 'registry' && row.step !== 'terminate')) continue;
        const e = entryOf(hosts, row.old.toLowerCase(), 'retired');
        const rowLease = typeof row.leaseId === 'string' ? row.leaseId : typeof row.instanceId === 'string' ? row.instanceId : undefined;
        if (rowLease) e.retiredLeases.add(rowLease);
        const atMs = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
        if (Number.isFinite(atMs)) e.retiredAtMs = Math.max(e.retiredAtMs ?? -Infinity, atMs);
        if (!e.reason || e.status === 'retired') e.reason = `machine-lifecycle:${row.step}`;
      }
    } catch { /* optional machine-lifecycle ledger */ }
    return { hosts, hqNetworkCut: hqNetworkDegraded(stateRoot) };
  } catch { return null; }
}

/** Active lease/instance id for `host` when launching a remoteRun (E4). */
export function activeHostLeaseId(stateRoot: string, host: string, nowMs: number): string | undefined {
  const info = readRemoteHostFacts(stateRoot, nowMs)?.hosts.get(host.toLowerCase());
  return info?.status === 'active' ? info.leaseId : undefined;
}

/** Pure (C1 · E4): why this running remoteRun job's host/lease is retired or replaced · null = live/unknown. */
export function hostRetirementReason(job: Pick<Job, 'host' | 'startedAt' | 'updatedAt' | 'remoteRun'>, facts: RemoteHostFacts | null): string | null {
  const info = facts && job.host ? facts.hosts.get(job.host.toLowerCase()) : undefined;
  if (!info) return null;
  const startedMs = Date.parse(job.startedAt ?? job.updatedAt);
  const terminatedAfterStart = info.retiredAtMs !== undefined && Number.isFinite(info.retiredAtMs) && Number.isFinite(startedMs)
    && info.retiredAtMs >= startedMs && (info.activeSinceMs === undefined || !Number.isFinite(info.activeSinceMs) || info.retiredAtMs >= info.activeSinceMs);
  const jobLease = job.remoteRun?.hostLeaseId;
  if (jobLease) {
    if (info.status === 'active') {
      if (info.leaseId && info.leaseId !== jobLease) return `host-lease-replaced: ${job.host} lease ${jobLease} replaced by ${info.leaseId}`;
      if (info.retiredLeases?.has(jobLease)) return `host-lease-retired: ${job.host} lease ${jobLease} retired`;
      return terminatedAfterStart ? `host-terminated: ${job.host} (${info.reason ?? 'terminated'})` : null;
    }
    return !info.leaseId || info.leaseId === jobLease || info.retiredLeases?.has(jobLease) ? `host-retired: ${job.host} (${info.reason ?? 'retired'})` : null;
  }
  return info.status === 'retired' ? `host-retired: ${job.host} (${info.reason ?? 'retired'})`
    : terminatedAfterStart ? `host-terminated: ${job.host} (${info.reason ?? 'terminated'})` : null;
}

/** Pure (C2): is this running remoteRun job on an active registered host overdue without a confirmed poll? */
export function isRemoteOverdue(job: Pick<Job, 'kind' | 'host' | 'startedAt' | 'updatedAt' | 'timeoutMin' | 'remoteRun'>, kinds: JobKinds, nowMs: number, facts: RemoteHostFacts | null): { overdue: boolean; why: string } {
  if (!facts || !job.host || !job.remoteRun || facts.hosts.get(job.host.toLowerCase())?.status !== 'active') return { overdue: false, why: '' };
  const kind = kinds.kinds.get(job.kind), ceilingMin = kind ? kind.timeoutMin : job.timeoutMin ?? kinds.desk.keepDoneMin;
  const anchorMs = Date.parse(job.remoteRun.lastConfirmedAt ?? job.startedAt ?? job.updatedAt);
  if (!isJobOverrun(nowMs, anchorMs, ceilingMin, kinds.desk.overrunMultiplier)) return { overdue: false, why: '' };
  const windowMin = Math.round(ceilingMin * kinds.desk.overrunMultiplier * 10) / 10;
  const detail = job.remoteRun.lastPollError ? ` (${job.remoteRun.lastPollError.slice(0, 80)})` : '';
  return { overdue: true, why: `host-unreachable: ${job.host} no confirmed poll for ${windowMin}m (${ceilingMin}m × ${kinds.desk.overrunMultiplier})${detail}` };
}

/** Pure (E2): suppress mass requeue when HQ's own network is cut or every active host with remote jobs is unreachable at once. */
export function isHqNetworkCut(facts: RemoteHostFacts | null, activeRemoteHosts: ReadonlySet<string>, overdueHosts: ReadonlySet<string>, commonFailureFraction?: number): boolean {
  if (!facts || overdueHosts.size === 0) return false;
  if (facts.hqNetworkCut) return true;
  if (activeRemoteHosts.size < 2 || overdueHosts.size < activeRemoteHosts.size) return false;
  const frac = typeof commonFailureFraction === 'number' && Number.isFinite(commonFailureFraction) ? Math.min(1, Math.max(0.51, commonFailureFraction)) : 1;
  let totalActive = 0;
  for (const h of facts.hosts.values()) if (h.status === 'active') totalActive++;
  return overdueHosts.size / Math.max(totalActive, activeRemoteHosts.size) >= frac;
}

/** Raise one merged incident via kit/incident when HQ network cut suppresses mass remote-run requeues (E2). */
export function recordDeskHqNetworkCutIncident(stateRoot: string, detail: { readonly hosts: readonly string[]; readonly jobs: readonly string[] }, nowMs: number): void {
  try {
    const incident = require('../incident/index.js') as typeof import('../incident/index.js');
    const { policy } = incident.loadIncidentPolicy();
    if (!policy) return;
    const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const { accountableOf } = require('../liaison/rnr.js') as typeof import('../liaison/rnr.js');
    const liaison = loadLiaisonMap(), owner = (liaison && accountableOf(liaison.rnr, 'pregate')) || policy.coordinatorDefault;
    incident.raise({ stateRoot, policy }, {
      key: DESK_HQ_NETWORK_CUT, owner, by: 'GATE-DESK', evidence: { hosts: detail.hosts, jobs: detail.jobs },
      detail: `HQ network cut: ${detail.hosts.length} registered host(s) unreachable (${detail.hosts.join(', ')}); suppressed requeue of ${detail.jobs.length} remote job(s)`,
    }, new Date(nowMs));
  } catch (error) { debug.log('gate-desk', 'hq-network-cut-incident-failed', { error: String(error) }); }
}
