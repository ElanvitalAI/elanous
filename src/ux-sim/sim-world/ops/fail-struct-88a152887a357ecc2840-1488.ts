import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAIL-STRUCT-88A152887A357ECC2840-1488',
  title: 'Restore fixed hand worker dependencies and verify B-HAND on a fresh probe',
  async run(ctx) {
    // The runner's universe can live under the real operational root, where test ledger writes are refused.
    const root = mkdtempSync('/tmp/sc962-universe-');
    try {
    const host: HostFact = { host: 'spot-aws-12211508-a420c34b', roles: ['hand'], tags: ['role:hand', 'billing:fixed'],
      paid: true, paidApproved: true, preemptible: false, hq: false, health: 'healthy', priority: 0,
      ncpu: null, note: null, source: 'ledger', state: 'active' };
    const home = join(root, 'worker'), repo = join(home, 'source/elanous-ready');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(home, '.bun/bin'), { recursive: true });
    writeFileSync(join(home, '.bun/bin/bun'), '#!/bin/sh\n[ "$*" = "install --frozen-lockfile" ] && mkdir node_modules\n', { mode: 0o755 });
    const ledger = resourceLedgerPath(root);
    const policy = loadReadinessPolicy();
    let time = Date.parse('2026-12-22T08:00:00Z');
    const now = () => new Date(time);
    const trace: string[] = [];
    const deps: SweepDeps = { hosts: [host], policy, done: null, now, inboxRoot: root,
      role: { hqVersion: '0.4.24', maxPatchLag: 0 },
      writeRows: rows => liveWriteRows(rows, ledger, now()),
      ssh: async () => {
        time += 1000;
        const ready = existsSync(join(repo, 'node_modules'));
        trace.push(ready ? 'ready' : 'missing');
        const stdout = Object.entries({ os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0',
          remote_peer: 'ok', relay_session: 'ok', data_disk: 'ok', tailnet: 'ok', repo, modules: ready ? repo : '', native: ready ? 'ok' : 'missing', pty_spawn: ready ? 'ok' : 'missing:node_modules', gate_runtime: 'ok', gate_mirror: 'ok',
          disk_free_kb: '209715200', mem_total_kb: '33554432', epoch: String(time / 1000), brain_auth: 'ok',
          work_tree: 'true', origin_url: 'https://example.invalid/elanous.git', git_name: 'Synthetic', git_email: 'worker@example.invalid', eln_version: '0.4.24',
        }).map(([k, v]) => k + '=' + v).join('\n');
        return { status: 0, stderr: '', stdout, startMs: time, endMs: time };
      } };
    for (let i = 0; i < 6; i++) {
      const report = await sweepReadiness(deps);
      const result = report.results[0]!;
      if (report.measured !== 1 || result.host !== host.host || result.outcome !== 'not-ready' || result.actions?.length)
        return simWorldFailure(`Expected repair-disabled sweep ${i + 1} to measure ${host.host} as not-ready with no repair; observed ${JSON.stringify({ measured: report.measured, host: result.host, outcome: result.outcome, actions: result.actions })}`);
      const gaps = result.capabilityGaps?.after.filter(g => g.bundle === 'B-HAND');
      if (result.failed.join() !== 'node_modules,pty_spawn' || gaps?.length !== 1 || gaps[0]?.bundle !== 'B-HAND'
        || gaps[0].tier !== 'fixed' || gaps[0].missing.join() !== 'base' || gaps[0].recipes.map(r => r.id).join() !== 'runtime')
        return simWorldFailure(`Expected failed node_modules,pty_spawn and fixed B-HAND missing base with runtime recipe; observed ${JSON.stringify({ failed: result.failed, gaps })}`);
    }
    const pending = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity' && r.line.includes('/B-HAND:'));
    if (pending.length !== 1 || pending[0]?.line !== `Capability gap ${host.host}/B-HAND: restore granted abilities and remeasure.` || pending[0]?.count !== 1 || pending[0]?.observationRevision !== 5 || pending[0].closed !== undefined)
      return simWorldFailure(`Expected one open failure with count 1 and five repeat observations; observed ${JSON.stringify(pending)}`);
    const apply = liveApply(policy, async (_, script) => {
      trace.push('repair');
      const r = Bun.spawnSync(['sh', '-c', script], { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin' } });
      if (r.exitCode !== 0) trace.push(`repair failed ${r.exitCode}: ${r.stderr.toString()}`);
      return { status: r.exitCode, stderr: r.stderr.toString(), stdout: '', startMs: time, endMs: time };
    }, home);
    const sweep = await sweepReadiness({ ...deps, apply });
    if (sweep.measured !== 1 || sweep.results[0]?.host !== host.host || sweep.results[0]?.actions?.join() !== 'fixed-kit:applied')
      return simWorldFailure(`Expected shipped sweep to measure ${host.host} and apply fixed-kit; observed ${JSON.stringify({ measured: sweep.measured, host: sweep.results[0]?.host, actions: sweep.results[0]?.actions ?? null })}`);
    const follow = await sweepReadiness({ ...deps, apply });
    const meta = foldWorld(readResourceLedger(ledger), now()).actors.find(a => a.host === host.host)?.meta;
    const view = capabilityView({ ...host, readiness: meta?.readiness as ReadinessRow, capability: meta?.capability }, time);
    ctx.recorder.event('hand-recovery', { trace, roles: view.roles, gaps: sweep.results[0]?.capabilityGaps });
    if (trace.join() !== 'missing,missing,missing,missing,missing,missing,missing,repair,ready,ready'
      || sweep.results[0]?.capabilityGaps?.after.length !== 0 || sweep.written !== 1
      || follow.results[0]?.outcome !== 'ready' || !view.bundles.includes('B-HAND') || view.roles.join() !== 'hand'
      || !failures(root).some(r => r.id === pending[0]!.id && r.status === 'closed' && r.count === 1 && r.observationRevision === 5))
      return simWorldFailure(`Expected repair, ready B-HAND, one row and closed failure count 1 revision 5; observed ${JSON.stringify({ trace, roles: view.roles, bundles: view.bundles, sweep: sweep.results[0], written: sweep.written, follow: follow.results[0], failures: failures(root) })}`);
    return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
