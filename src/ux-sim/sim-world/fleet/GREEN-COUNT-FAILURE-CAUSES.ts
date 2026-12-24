import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { harvestFunnel } from '../../../kit/fleet-conductor/harvest-funnel.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export function check(ctx: SimWorldScenarioContext): string | null {
  const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const failures = Array.from({ length: 90 }, (_, i) => `FAIL-${i}`);
  const delivered = Array.from({ length: 19 }, (_, i) => `DONE-${i}`);
  const ids = [...failures, ...delivered];
  const at = '2026-12-22T16:00:00.000Z';
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, batches: { b: { id: 'b', host: 'far', goals: ids, at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'spot' } }, goals: Object.fromEntries(ids.map(id => [id, { id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: 'works', route: 'goal', why: '', goal: 'Do it.', status: 'placed', attempts: 0, at, triedHosts: [], batch: 'b', host: 'far' }])) }));
  const mails: string[] = [];
  const ports = { hosts: () => ['far'], preemptible: () => true, prView: () => ({ state: 'OPEN', head: 'a'.repeat(40), isDraft: true, branch: 'fleet/x', base: 'main' }), crossStatus: () => new Map(), mainSubjectsRead: () => [], readBatch: () => JSON.stringify({ envelopes: ids.map(id => ({ id, state: 'done', summary: id.startsWith('DONE-') ? `Finished work.\nCAPSULE_SHIP ${id} branch=fleet/${id}` : '' })) }), mail: (_key: string, _from: string, to: string) => { mails.push(to); return true; } } satisfies Partial<Record<keyof ConductorPorts, unknown>>;
  const d: ConductorDeps = { dir, now: new Date(Date.parse(at) + 600_000), runId: 'sim', policy: loadFleetConductorPolicy(), ports: ports as unknown as ConductorPorts };
  nodeHarvest(d);
  const ledger = readLedger(d);
  const rows = ledger.batches.b!.outcomes ?? [];
  const funnel = harvestFunnel(ledger, () => false, 0);
  const count = funnel.reduce((n, row) => n + row.harvested - row.finished, 0);
  const failed = rows.filter(r => failures.includes(r.goal));
  const sent = rows.filter(r => delivered.includes(r.goal));
  const owner = loadCausePolicy().unnamed.owner;
  const ok = count === 90 && failed.length === 90 && sent.length === 19 && failed.every(r => !!r.cause && !!r.action && !!r.owner) && sent.every(r => r.class === 'handed-over' && !r.cause) && failed[0]?.owner === owner;
  return ok ? null : JSON.stringify({ count, failures: failed.length, delivered: sent.length, failed: failed.slice(0, 2), sent: sent.slice(0, 2), owner, mails: mails.slice(0, 2) });
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COUNT-FAILURE-CAUSES', title: 'Fleet harvest names failures and excludes delivered work', async run(ctx) { const red = check(ctx); return red ? simWorldFailure(red) : { ok: true }; } }];
