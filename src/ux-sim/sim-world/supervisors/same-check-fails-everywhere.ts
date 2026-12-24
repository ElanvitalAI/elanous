// SAME-CHECK-FAILS-EVERYWHERE: partial evidence for correlated-check incident detection.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function exercise(root: string) {
  const now = Date.parse('2026-12-22T08:00:00Z');
  const hosts = Array.from({ length: 6 }, (_, i) => ({ host: `synthetic-${i}`, roles: ['hand'], hq: false,
    paid: false, paidApproved: false, health: 'healthy', priority: 1, ncpu: 1, note: null, source: 'ledger',
    readiness: { verdict: 'ready', at: new Date(now - 1000).toISOString(), failed: [], passed: ['base', 'clock'] } } as HostFact));
  const rows: { host: string; row: ReadinessRow }[] = [];
  const probe = (skew: boolean) => Object.entries({ os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2',
    git: 'git version 2.43.0', tailnet: 'ok', repo: '/synthetic/work', modules: '/synthetic/work', native: 'ok',
    disk_free_kb: '209715200', mem_total_kb: '33554432', epoch: String(now / 1000 - (skew ? 3600 : 0)), pty_spawn: 'ok' })
    .map(([k, v]) => `${k}=${v}`).join('\n');
  const tick = (count: number, inboxRoot: string) => sweepReadiness({ policy: loadReadinessPolicy(), done: null, hosts,
    now: () => new Date(now), tipEpoch: null, inboxRoot,
    ssh: async host => ({ status: 0, stdout: probe(Number(host.split('-')[1]) < count), stderr: '', startMs: now, endMs: now }),
    writeRows: batch => { rows.push(...batch); return batch.length; } });
  const edge = join(root, 'edge');
  const under = await tick(2, edge);
  assert.deepEqual(under.results.filter(r => r.outcome === 'not-ready').map(r => r.failed), [['clock'], ['clock']]);
  assert.equal(failures(edge).filter(r => r.ref === 'host-readiness:clock').length, 0);
  const inbox = join(root, 'incident');
  const result = await tick(3, inbox);
  assert.deepEqual(result.results.filter(r => r.outcome === 'not-ready').map(r => r.failed), [['clock'], ['clock'], ['clock']]);
  const incident = failures(inbox).filter(r => r.ref === 'host-readiness:clock');
  assert.equal(incident.length, 1);
  assert.equal(incident[0]?.count, 1);
  await tick(3, inbox);
  assert.equal(failures(inbox).filter(r => r.ref === 'host-readiness:clock').length, 1);
  assert.equal(failures(inbox).find(r => r.ref === 'host-readiness:clock')?.count, 1);
  // Explicitly expose the remaining defect; this scene is not full cell evidence.
  assert.equal(rows.filter(r => r.row.verdict === 'not-ready').length > 0, true);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAME-CHECK-FAILS-EVERYWHERE', title: 'Correlated readiness check failures (partial)',
  async run(ctx) { try { await exercise(ctx.universeRoot); return { ok: true }; }
    catch (e) { return simWorldFailure('partial shared-check detection failed', String(e)); } },
}];
