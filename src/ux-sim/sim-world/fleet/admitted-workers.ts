import type { ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';

// Node fixtures use equal ready workers unless a load ratio is supplied.
export function admittedWorkers(hosts: string[], load: Record<string, number | null> = {}): ConductorPorts['hosts'] {
  const now = Date.now();
  const at = new Date(now).toISOString();
  const place = gatePlacement(now, { event() {} }, undefined, { slots: null, facts: hosts.map(host => ({
    host, roles: ['hand'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 0,
    ncpu: 64, loadAt: at, load1: load[host] === null ? null : (load[host] ?? 0) * 64, memAvailGb: 256,
    diskFreeMb: 65536, note: null, source: 'ledger', readiness: { verdict: 'ready', at, failed: [], passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity'] },
  })) });
  return (_, request) => request ? place({ ...request, purpose: 'ta-launch', kind: 'fleet-batch' }) : hosts;
}
