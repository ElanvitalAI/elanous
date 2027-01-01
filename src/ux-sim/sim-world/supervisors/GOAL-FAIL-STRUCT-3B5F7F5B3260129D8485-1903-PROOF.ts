// GOAL-FAIL-STRUCT-3B5F7F5B3260129D8485-1903-PROOF — Spot host missing fleet-work restores B-SHARD via spot-kit and remeasures
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { repairs, type Apply } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-3B5F7F5B3260129D8485-1903-PROOF',
  title: 'Spot host missing work dir restores B-SHARD capability via spot-kit and closes the gap',
  async run(ctx) {
    const root = ctx.universeRoot;
    const host: HostFact = {
      host: 'spot-sim-bshard-01',
      roles: ['test', 'test-shard'],
      tags: ['role:test', 'role:test-shard', 'billing:spot'],
      paid: true,
      paidApproved: true,
      preemptible: true,
      hq: false,
      health: 'healthy',
      priority: 0,
      ncpu: null,
      note: null,
      source: 'ledger',
      state: 'active',
    };
    const home = join(root, 'worker');
    const repo = join(home, 'source/elanous-ready');
    const workDir = join(home, 'fleet-work');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, 'node_modules'), { recursive: true });

    const ledger = resourceLedgerPath(root);
    const policy = loadReadinessPolicy();
    let time = Date.parse('2026-12-22T16:45:00Z');
    const now = () => new Date(time);
    recordWorldEvents([{
      event: 'world-actor',
      at: now().toISOString(),
      by: 'GUARDIAN',
      actor: {
        id: `vm:${host.host}`,
        kind: 'vm',
        mode: 'owner',
        registered: true,
        host: host.host,
        meta: { roles: [...host.roles], tags: [...(host.tags ?? [])], paid: true, paidApproved: true, preemptible: true, health: 'healthy', registryHealth: 'ready', registryState: 'active' },
      },
    }], ledger);
    const trace: string[] = [];
    const mirrorMaxMainAgeS = loadReadinessContract().mirrorMaxMainAgeS;
    let staleMirror = false;

    const deps: SweepDeps = {
      hosts: [host],
      policy,
      done: null,
      now,
      inboxRoot: root,
      role: { hqVersion: '0.4.24', maxPatchLag: 0, mirrorMaxMainAgeS },
      writeRows: rows => liveWriteRows(rows, ledger, now()),
      ssh: async () => {
        time += 1000;
        const hasWorkDir = existsSync(workDir);
        trace.push(hasWorkDir ? 'work-ok' : 'work-missing');
        const stdout = Object.entries({
          os: 'Linux',
          arch: 'x86_64',
          bun: '1.4.2',
          node: 'v25.8.2',
          git: 'git version 2.43.0',
          remote_peer: 'ok',
          relay_session: 'ok',
          relay_status: 'ok',
          tailnet: 'ok',
          tailnet_name: 'ok',
          worker_identity: 'ok',
          impl_role: 'ok',
          gate_role: 'ok',
          unheld: 'ok',
          repo,
          modules: repo,
          native: 'ok',
          gate_mirror: hasWorkDir ? 'ok' : 'failed',
          gate_mirror_main: 'a'.repeat(40),
          gate_mirror_main_epoch: String(time / 1000 - (staleMirror ? mirrorMaxMainAgeS + 1 : 0)),
          gate_mirror_now: String(time / 1000),
          gate_runtime: 'ok',
          pty_spawn: 'ok',
          root_free_kb: '209715200',
          disk_free_kb: '209715200',
          mem_total_kb: '33554432',
          root_scratch: hasWorkDir ? 'ok' : 'failed',
          data_disk: 'failed',
          epoch: String(time / 1000),
          brain_auth: 'ok',
          work_tree: 'true',
          origin_url: 'https://github.com/joosung80/elanous-agent.git',
          git_name: 'Synthetic',
          git_email: 'worker@example.invalid',
          eln_version: '0.4.24',
        }).map(([k, v]) => `${k}=${v}`).join('\n');
        return { status: 0, stderr: '', stdout, startMs: time, endMs: time };
      },
    };

    for (let i = 0; i < 5; i++) {
      const result = (await sweepReadiness(deps)).results[0]!;
      const gaps = result.capabilityGaps?.after.filter(g => g.bundle === 'B-SHARD');
      if (gaps?.length !== 1 || gaps[0]?.tier !== 'spot' || gaps[0].missing.join() !== 'gate_mirror'
        || gaps[0].recipes[0]?.id !== 'runtime') {
        return simWorldFailure(JSON.stringify({ gaps }), 'Expected initial B-SHARD gate_mirror gap');
      }
    }

    const pending = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity' && r.line.includes('/B-SHARD:'));
    if (pending.length !== 1 || pending[0]?.count !== 1 || pending[0].closed !== undefined) {
      return simWorldFailure(JSON.stringify(pending), 'Expected one open B-SHARD capability gap');
    }

    const arg = catchupArg(loadSpotPolicy(), null, '~/mirror/elanous-agent.git');
    if (arg.workDir !== '~/fleet-work') {
      return simWorldFailure(JSON.stringify(arg), 'Expected catchupArg to include workDir');
    }

    const apply: Apply = async (action) => {
      trace.push(`repair:${action}`);
      if (action !== 'spot-kit') return false;
      mkdirSync(workDir, { recursive: true });
      return true;
    };

    const sweep = await sweepReadiness({ ...deps, apply });
    const follow = await sweepReadiness({ ...deps, apply });
    const meta = foldWorld(readResourceLedger(ledger), now()).actors.find(a => a.host === host.host)?.meta;
    const view = capabilityView({ ...host, readiness: meta?.readiness as ReadinessRow, capability: meta?.capability }, time);

    const fixedHost: HostFact = { ...host, host: 'fixed-sim-01', preemptible: false, tags: ['role:test', 'role:test-shard', 'billing:fixed'] };
    const fixedRepairs = repairs(fixedHost, sweep.results[0]!);

    ctx.recorder.event('spot-bshard-recovery', { trace, roles: view.roles, bundles: view.bundles, gaps: sweep.results[0]?.capabilityGaps });

    if (trace.join() !== 'work-missing,work-missing,work-missing,work-missing,work-missing,work-missing,repair:spot-kit,work-ok,work-ok'
      || sweep.results[0]?.capabilityGaps?.after.length !== 0
      || sweep.results[0]?.actions?.includes('verification:failed')
      || follow.results[0]?.outcome !== 'ready'
      || !view.bundles.includes('B-SHARD')
      || !view.roles.includes('test-shard')
      || !failures(root).some(r => r.id === pending[0]!.id && r.status === 'closed' && r.count === 1)
      || fixedRepairs.includes('spot-kit')) {
      return simWorldFailure(JSON.stringify({ trace, actions: sweep.results[0]?.actions, written: sweep.written, writeFailed: sweep.writeFailed, ledger, events: readResourceLedger(ledger).length, actors: foldWorld(readResourceLedger(ledger), now()).actors.map(a => ({ id: a.id, kind: a.kind, host: a.host })), bundles: view.bundles, roles: view.roles, fixedRepairs }),
        'Expected verified B-SHARD restoration via spot-kit and durable closure');
    }

    staleMirror = true;
    const stale = (await sweepReadiness(deps)).results[0]!;
    const staleGap = stale.capabilityGaps?.after.find(g => g.bundle === 'B-SHARD');
    if (stale.outcome !== 'ready' || stale.failed.length !== 0 || staleGap?.missing.join() !== 'gate_mirror') {
      return simWorldFailure(JSON.stringify({ stale }), 'Expected only the stale mirror to block B-SHARD');
    }

    return { ok: true };
  },
}];
