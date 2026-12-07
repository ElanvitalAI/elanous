// Done-when 1: An unknown blocked-sync gap is observed, repaired by an allowed graph node, and handback completes without rollback.
// Done-when 2: The learned repair node is recorded for inclusion in a graph YAML PR.
// Done-when 3: Handback returns the lease and services to primary via the graph without losing standby data.
// This exercises the shipped HQ move graph directly, not a simulated supervisor implementation.
import { mkdirSync, readlinkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { runHqMoveGraph, type HqMovePorts } from '../../../hq/promote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MOVER-ARG-SUPERVISOR',
  title: 'HQ move supervisor adapts to an unknown gap and feeds it back',
  async run(ctx) {
    const deviceDir = join(ctx.universeRoot, 'device');
    mkdirSync(deviceDir, { recursive: true });
    const link = join(deviceDir, 'sync-target');
    symlinkSync('stale', link);
    const host = { holder: 'standby', primaryData: '', standbyData: 'standby-write', services: 'standby' };
    let rollbacks = 0;
    const ports: HqMovePorts = {
      preflight: () => ({ ok: host.holder === 'standby', measurement: `holder=${host.holder}` }),
      finalSync: () => {
        if (readlinkSync(link) !== 'primary') return { ok: false, measurement: `unknown-gap: sync blocked by stale link ${link}` };
        host.primaryData = host.standbyData;
        return { ok: true, measurement: 'synced' };
      },
      leaseSwitch: () => { host.holder = 'primary'; return { ok: true, measurement: 'lease switched' }; },
      promoteServices: () => { host.services = 'primary'; return { ok: true, measurement: 'services started' }; },
      verify: () => ({ ok: host.primaryData === 'standby-write' && host.holder === 'primary' && host.services === 'primary', measurement: 'handback checked' }),
      reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
      rollback: () => { rollbacks++; return { ok: true, measurement: 'rolled back' }; },
    };
    const result = await runHqMoveGraph({ to: 'primary', direction: 'handback', apply: true, runsRoot: join(ctx.universeRoot, 'runs'), ports });
    const receipts = result.receipts.map(row => ({ node: row.nodeId, status: row.status, measurement: row.measurement }));
    ctx.recorder.event('hq-move-handback', { ok: result.ok, path: result.path, receipts, host, rollbacks });
    // A node and PR proposal must be real receipts, not a repair performed by the fake device.
    const repaired = result.ok && readlinkSync(link) === 'primary' && rollbacks === 0;
    const learned = receipts.some(row => row.node === 'repair-stale-link' && row.status === 'done')
      && receipts.some(row => row.node === 'propose-graph-yaml-pr' && row.status === 'done');
    const returned = result.ok && host.holder === 'primary' && host.services === 'primary' && host.primaryData === 'standby-write';
    const checks = { unknownGapAdapted: repaired, repairFedBack: learned, handbackComplete: returned };
    ctx.recorder.event('literal-checks', checks);
    if (!repaired) return { ok: false, reason: 'unknown sync gap is not adapted by the HQ move supervisor', diff: `unknown sync gap is not adapted by the HQ move supervisor: ${JSON.stringify(checks)}; path=${result.path.join(' -> ')}` };
    if (!learned) return { ok: false, reason: 'repair node is not proposed in a graph YAML PR', diff: `repair node is not proposed in a graph YAML PR: ${JSON.stringify(receipts)}` };
    if (!returned) return { ok: false, reason: 'graph handback did not restore primary without data loss', diff: `graph handback did not restore primary without data loss: ${JSON.stringify(host)}` };
    return { ok: true };
  },
}];
