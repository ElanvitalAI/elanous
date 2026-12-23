// FAIL-STRUCT-7F8267EAC94F6F8D380A-803 — Identical capability gaps do not inflate repeat failure counts across readiness sweeps
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-7F8267EAC94F6F8D380A-803',
    title: 'Identical capability gaps do not inflate repeat failure counts across readiness sweeps',
    async run(ctx) {
      const root = ctx.universeRoot;
      const hostName = 'spot-aws-12211508-a420c34b';
      const host: HostFact = {
        host: hostName,
        roles: ['test', 'test-shard'],
        tags: ['billing:ondemand', 'role:test', 'role:test-shard'],
        paid: true,
        paidApproved: true,
        preemptible: false,
        hq: false,
        health: 'healthy',
        priority: 0,
        ncpu: null,
        note: null,
        source: 'ledger',
        state: 'active',
      };

      let nowMs = Date.parse('2026-12-22T12:00:00Z');
      let baseReady = false;
      let diskReady = false;
      const ledger = resourceLedgerPath(root);
      recordWorldEvents([{
        event: 'world-actor',
        by: 'GUARDIAN',
        at: new Date(nowMs - 1000).toISOString(),
        actor: {
          id: 'vm:' + hostName,
          host: hostName,
          mode: 'owner',
          kind: 'vm',
          registered: true,
          meta: {
            paid: true,
            paidApproved: true,
            preemptible: false,
            health: 'healthy',
            registryHealth: 'ready',
            registryState: 'active',
            roles: ['test', 'test-shard'],
            tags: ['billing:ondemand', 'role:test', 'role:test-shard'],
          },
        },
      }] as Parameters<typeof recordWorldEvents>[0], ledger);

      const probe = (): SshResult => ({
        status: 0,
        stderr: '',
        startMs: nowMs,
        endMs: nowMs,
        stdout: Object.entries({
          os: 'Linux',
          arch: 'aarch64',
          bun: '1.3.4',
          node: baseReady ? 'v25.8.2' : '',
          git: 'git version 2.43.0',
          tailnet: 'ok',
          repo: '/synthetic/work',
          modules: '/synthetic/work',
          native: 'ok',
          disk_free_kb: '209715200',
          mem_total_kb: '33554432',
          epoch: String(nowMs / 1000),
          gate_mirror: 'ok',
          pty_spawn: 'ok',
          data_disk: diskReady ? 'ok' : 'missing',
          work_tree: 'true',
          git_name: 'Synthetic',
          git_email: 'synthetic@example.invalid',
        }).map(([k, v]) => `${k}=${v}`).join('\n'),
      });

      const deps = {
        hosts: [host],
        policy: loadReadinessPolicy(),
        done: null,
        now: () => new Date(nowMs),
        inboxRoot: root,
        ssh: async () => probe(),
        writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) =>
          liveWriteRows(rows, ledger, new Date(nowMs)),
      };

      // 5 consecutive readiness sweeps with the exact same unresolved B-SHARD capability gap.
      for (let i = 0; i < 5; i++) {
        await sweepReadiness(deps);
        nowMs += 300_000;
      }

      const pending = failures(root).filter(row => row.by === 'HEAL' && row.ref === 'fleet-capacity');
      if (pending.length !== 1) {
        return simWorldFailure(`pending=${pending.length}`, 'Expected 1 open capability gap row across 5 sweeps');
      }
      if (pending[0]?.line !== 'Capability gap spot-aws-12211508-a420c34b/B-SHARD: restore granted abilities and remeasure.') {
        return simWorldFailure(`line=${pending[0]?.line}`, 'Unexpected capability gap failure line');
      }
      if (pending[0]?.count !== 1) {
        return simWorldFailure(`count=${pending[0]?.count}`, 'Unchanged capability gap inflated repeat count');
      }
      const evidence = JSON.parse(pending[0]?.evidence ?? '{}') as { tier?: string; bundle?: string; missing?: string[] };
      if (evidence.tier !== 'fixed' || evidence.bundle !== 'B-SHARD' || evidence.missing?.join(',') !== 'base,data_disk') {
        return simWorldFailure(JSON.stringify(evidence), 'Expected fixed B-SHARD gap missing base,data_disk');
      }

      const promoted: string[] = [];
      promoteRepeatFailures(root, nowMs, (_, cell) => { promoted.push(cell.id); });
      if (promoted.length !== 0) {
        return simWorldFailure(JSON.stringify(promoted), 'Unchanged capability gap must not promote to FAIL-STRUCT');
      }

      // Restore granted abilities and remeasure: gap clears and closes the open failure.
      baseReady = true;
      diskReady = true;
      const restored = await sweepReadiness(deps);
      const after = restored.results[0]?.capabilityGaps?.after ?? [];
      if (after.length !== 0) {
        return simWorldFailure(JSON.stringify(after), 'Expected 0 capability gaps after restoration and remeasurement');
      }

      const closed = failures(root).filter(row => row.by === 'HEAL' && row.ref === 'fleet-capacity');
      if (closed.length !== 1 || closed[0]?.status !== 'closed' || closed[0]?.owner !== 'HEAL') {
        return simWorldFailure(JSON.stringify({ writeFailed: restored.writeFailed, changed: restored.changed, closed }), 'Expected closed HEAL failure after remeasurement');
      }

      const actor = foldWorld(readResourceLedger(ledger), new Date(nowMs)).actors.find(a => a.host === hostName);
      const cap = (actor?.meta.capability ?? {}) as Record<string, { ok?: boolean }>;
      if (cap.base?.ok !== true || cap.data_disk?.ok !== true) {
        return simWorldFailure(JSON.stringify(cap), 'Expected base and data_disk capability ok in world ledger');
      }

      ctx.recorder.event('fail-struct-7f8267eac94f6f8d380a-803', {
        pendingCount: pending[0]?.count,
        promoted: promoted.length,
        afterGaps: after.length,
        closedStatus: closed[0]?.status,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 6, timeMs: 100 });
      return { ok: true };
    },
  },
];
