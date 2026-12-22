// SUBAGENT-FLEET-CANARY-3: rail-installed adapter for FLEET-SUBAGENT-CAPSULE-PATH.
// The caller supplies its live subagent runner through FleetPoolPorts and drives tick().
// Observation: one durable row per rail request. Basis: all three lane receipts.
// Recovery: an unfinished owner requires reconciliation; failures leave a reason card.
import { createFleetPool, type FleetPoolPorts, type PoolNotification } from '../../worker/fleet-pool.js';
import { canaryLedger, queueCanary } from '../../worker/fleet-canary-ledger.js';
import type { ResourceFacts } from '../resource-facts/index.js';

export const canaryLanes = ['local', 'remote', 'spot'] as const;
type Lane = typeof canaryLanes[number];
export interface SubagentCanaryRow {
  request: string; installSha: string; state: 'running' | 'open' | 'held';
  passed: number; required: number; reasons: string[];
  results: Partial<Record<Lane, PoolNotification>>;
}
export interface SubagentCanaryPorts {
  pool: FleetPoolPorts;
  facts(): ResourceFacts;
  universe: string;
  payer: string;
  card(row: SubagentCanaryRow): void;
}

/** Real rail-event entry, with the verified rail ledger as authority, not the event's assertion. */
export function subagentRailInstalled(root: string, event: { kind: 'rail-installed'; request: string }, ports: SubagentCanaryPorts) {
  if (event.kind !== 'rail-installed') throw Error('Expected rail-installed event');
  queueCanary(root, event.request);
  const db = canaryLedger(root);
  const install = db.query('SELECT installSha FROM events WHERE request=?').get(event.request) as { installSha: string } | null;
  if (!install) { db.close(); throw Error('Missing verified rail install event'); }
  const previous = db.query('SELECT row FROM subagent_canaries WHERE request=?').get(event.request) as { row: string } | null;
  if (previous) {
    const row = JSON.parse(previous.row) as SubagentCanaryRow;
    if (row.state !== 'running') {
      db.close();
      if (row.state === 'held') ports.card(row);
      return { tick() {}, done: Promise.resolve(row) };
    }
    // A concurrent owner must not reset evidence or dispatch duplicate probes.
    db.close();
    throw Error('Subagent canary already running; reconcile its owner before retry');
  }
  const row: SubagentCanaryRow = { request: event.request, installSha: install.installSha,
    state: 'running', passed: 0, required: canaryLanes.length, reasons: [], results: {} };
  try {
    db.query('INSERT INTO subagent_canaries VALUES (?,?)').run(event.request, JSON.stringify(row));
  } finally { db.close(); }
  const save = () => {
    const ledger = canaryLedger(root);
    try { ledger.query('UPDATE subagent_canaries SET row=? WHERE request=?').run(JSON.stringify(row), event.request); }
    finally { ledger.close(); }
  };
  const pools = canaryLanes.map(lane => {
    // Membership constrains the request; fleet-pool still owns readiness, capacity, retry and placement.
    const bodies = () => {
      const hosts = ports.facts().hosts.filter(h => h.source === 'ledger' && h.health === 'healthy' &&
        (lane === 'local' ? h.hq : !h.hq && Boolean(h.preemptible) === (lane === 'spot')));
      return ports.pool.bodies().filter(b => b.kind === 'in-process' && hosts.some(h => h.host === b.host));
    };
    const token = `canary:${event.request}:${lane}:${install.installSha}`;
    const pool = createFleetPool({ captain: token, ports: { ...ports.pool, bodies,
      run: async (env, body, ctx) => {
        const result = await ports.pool.run(env, body, ctx);
        return { ...result, ok: result.ok && result.output.trim() === token };
      },
    }, deliver: receipt => {
      row.results[lane] = receipt;
      save();
    } });
    const answer = pool.launch({ taskId: token, description: `Rail subagent canary (${lane})`,
      prompt: `Reply with exactly ${token}`, payer: ports.payer, universe: ports.universe,
      shape: 'light', bodies: ['in-process'] });
    if (!answer.accepted) row.reasons.push(`${lane}: ${answer.reason}`);
    return pool;
  });
  const done = Promise.all(pools.map(p => p.idle())).then(() => {
    row.passed = canaryLanes.filter(lane => row.results[lane]?.ok && row.results[lane]?.body === 'in-process').length;
    row.state = row.passed === row.required ? 'open' : 'held';
    for (const lane of canaryLanes) {
      const result = row.results[lane];
      if (!result?.ok) row.reasons.push(`${lane}: ${result?.summary || 'Missing subagent receipt'}`);
    }
    save();
    if (row.state === 'held') ports.card(row);
    return row;
  });
  return { tick: () => pools.forEach(p => p.tick()), done };
}
