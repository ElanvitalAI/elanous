// OP-HANDLES-L5 (TRACE-OP-RESOURCE-OPTIMIZATION-1125 §6-3 · §7 L5): the pre-approved resource pool.
// A read-only run in the test universe on a pool host needs no RES approval — seats stop asking «RES 승인 슬롯?» and
// stop holding work behind it (11-25 13:30 MK «RES 확인 전 실행 금지» NEED HUMAN). The policy lives in
// graphs/policies/seat-assign.yaml (`preapproved_hosts`); RES owns the override in its ledger
// `<seat-state>/RES/PREGATE-HOSTS.json` ({ "hosts": [{ "host": "<host>", "preApproved": true }] }).
// A ledger that is present and readable replaces the policy (only its preApproved=true rows count); an absent ledger
// reads the policy file; an unreadable policy file or corrupted/unreadable ledger fails closed (empty allowlist).
// Anything outside the pool (prod universe · a write · another host · paid VM) asks as before.
// COORD-RIGHTS (CEO 11-27 08:0x): «read-only» was read by hands as «no temp file, no SQLite, no HEAD push» and every
// isolated test stalled on «사건별 인가» (mail #189564–#189596). The scope now says what a test-universe run may do:
// writes inside its own isolated temp HOME/TMPDIR (mkdtemp · SQLite · files) and fetching/pushing the head to the pool
// host. «Shared state» = the prod universe, another seat's worktree, the canonical ledgers — those still ask.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { seatAssignPolicyPath } from './seat-assign-policy.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';

export const PREAPPROVED_SCOPE = 'test-universe runs (own temp HOME/TMPDIR · mkdtemp · SQLite/file writes there · head fetch/push to the pool host)';
export const PREGATE_HOSTS_LEDGER = join('RES', 'PREGATE-HOSTS.json');

export interface PreapprovedPool {
  readonly hosts: readonly string[];
  readonly scope: string;
  /** Policy path, ledger path, or `fail-closed`. */
  readonly source: string;
}

const HOST = /^[a-z][a-z0-9-]{0,62}$/;

/** L5 pre-approved test hosts from graphs/policies/seat-assign.yaml (`preapproved_hosts`); fails closed (`[]`) if unreadable or invalid. */
export const preapprovedTestHosts = (
  policyPath: string = seatAssignPolicyPath(),
  readPolicy: (path: string) => string = p => readFileSync(p, 'utf8'),
): readonly string[] => {
  try {
    const doc = parse(readPolicy(policyPath)) as { preapproved_hosts?: unknown; preapproved_pool?: { roles?: unknown } } | null;
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.preapproved_hosts)) return [];
    if (doc.preapproved_pool !== undefined) {
      const roles = doc.preapproved_pool?.roles;
      if (!Array.isArray(roles) || roles.some(role => typeof role !== 'string') || !roles.includes('test')) return [];
    }
    const hosts: string[] = [];
    for (const entry of doc.preapproved_hosts) {
      if (typeof entry !== 'string') return [];
      const h = entry.trim().toLowerCase();
      if (!HOST.test(h)) return [];
      hosts.push(h);
    }
    return [...new Set(hosts)];
  } catch {
    return [];
  }
};

export type PreapprovedPolicyOption =
  | ((path: string) => string)
  | { readonly path?: string; readonly read?: (path: string) => string };

export function preapprovedPool(
  seatStateRoot: string,
  read: (path: string) => string = path => readFileSync(path, 'utf8'),
  policy: PreapprovedPolicyOption = {},
): PreapprovedPool {
  const policyPath = typeof policy === 'function' ? seatAssignPolicyPath() : (policy.path ?? seatAssignPolicyPath());
  const readPolicy = typeof policy === 'function' ? policy : policy.read;
  const path = join(seatStateRoot, PREGATE_HOSTS_LEDGER);
  let text: string;
  try {
    text = read(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      const hosts = preapprovedTestHosts(policyPath, readPolicy);
      return { hosts, scope: PREAPPROVED_SCOPE, source: hosts.length ? policyPath : 'fail-closed' };
    }
    return { hosts: [], scope: PREAPPROVED_SCOPE, source: 'fail-closed' };
  }
  try {
    const raw = JSON.parse(text) as { hosts?: unknown } | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.hosts)) {
      return { hosts: [], scope: PREAPPROVED_SCOPE, source: 'fail-closed' };
    }
    const hosts: string[] = [];
    for (const row of raw.hosts) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        return { hosts: [], scope: PREAPPROVED_SCOPE, source: 'fail-closed' };
      }
      const { host, preApproved } = row as { host?: unknown; preApproved?: unknown };
      if (typeof host !== 'string') {
        return { hosts: [], scope: PREAPPROVED_SCOPE, source: 'fail-closed' };
      }
      const normalized = host.trim().toLowerCase();
      if (!HOST.test(normalized)) {
        return { hosts: [], scope: PREAPPROVED_SCOPE, source: 'fail-closed' };
      }
      if (typeof preApproved !== 'boolean') {
        return { hosts: [], scope: PREAPPROVED_SCOPE, source: 'fail-closed' };
      }
      if (preApproved === true) {
        hosts.push(normalized);
      }
    }
    return { hosts: [...new Set(hosts)], scope: PREAPPROVED_SCOPE, source: path };
  } catch {
    return { hosts: [], scope: PREAPPROVED_SCOPE, source: 'fail-closed' };
  }
}

export interface RunRequest {
  readonly host: string;
  readonly universe: 'test' | 'sim' | 'prod';
  /** True when the run writes no SHARED state — writes inside its own isolated temp HOME/TMPDIR (mkdtemp · SQLite · files) count as read-only. */
  readonly readOnly: boolean;
}

export type RunApproval = { readonly needsResApproval: false; readonly reason: string } | { readonly needsResApproval: true; readonly reason: string };

/** Pure: does this run need a RES approval slot? */
export function runNeedsResApproval(run: RunRequest, pool: PreapprovedPool): RunApproval {
  const host = run.host.trim().toLowerCase();
  if (!pool.hosts.includes(host)) return { needsResApproval: true, reason: `host ${host} is not in the pre-approved pool (${pool.hosts.join(' · ') || 'empty'})` };
  if (run.universe === 'prod') return { needsResApproval: true, reason: 'the production universe is never pre-approved' };
  if (!run.readOnly) return { needsResApproval: true, reason: 'a run that writes shared state is never pre-approved' };
  return { needsResApproval: false, reason: `pre-approved: ${PREAPPROVED_SCOPE} on ${host}` };
}

/** The one line SeatAssign mails carry so the receiving seat does not ask RES first. */
export function preapprovalLine(pool: PreapprovedPool): string {
  if (!pool.hosts.length) return 'resources: the pre-approved pool is empty (RES ledger or policy) — ask RES before running';
  try {
    const facts = resourceFacts({ fresh: true, allowFallback: false });
    if (facts.registryRead === false) return 'resources: could not read host facts — ask RES before running';
    const exclusions = new Set<string>();
    const available = pool.hosts.filter(host => {
      const fact = facts.hosts.find(f => f.host.toLowerCase() === host.toLowerCase());
      if (facts.activeReservations?.some(r => r.host.toLowerCase() === host.toLowerCase()) || fact?.health === 'reserved') {
        exclusions.add('reservation');
        return false;
      }
      if (fact?.state && fact.state !== 'active') {
        exclusions.add('maintenance or inactive state');
        return false;
      }
      if (!fact || fact.health !== 'healthy' || (fact.registryHealth && fact.registryHealth !== 'ready')) {
        exclusions.add('health unavailable, unhealthy, or inactive');
        return false;
      }
      return true;
    });
    const suffix = exclusions.size ? ` · excluded: ${[...exclusions].join(', ')}; check with RES` : '';
    return available.length
      ? `resources: pre-approved pool ${available.join(' · ')} — ${PREAPPROVED_SCOPE} need no RES approval and no per-case authorization; just run (prod universe · shared-state writes · hosts outside the pool still ask RES)${suffix}`
      : `resources: no healthy pre-approved hosts available — check with RES${suffix}`;
  } catch {
    return 'resources: pre-approved host health unavailable — check with RES before running';
  }
}
