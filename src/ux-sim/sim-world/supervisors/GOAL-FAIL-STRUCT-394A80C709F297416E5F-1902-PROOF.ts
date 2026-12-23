// FAIL-STRUCT-394A80C709F297416E5F-1902 — Spot gate host B-PREGATE capability gap does not repeat across sweeps and clears via spot scratch substitution
import assert from 'node:assert/strict';
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { healBundleView } from '../../../kit/host-readiness/capability.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-394A80C709F297416E5F-1902-PROOF',
    title: 'Spot gate host satisfies B-PREGATE via root scratch and deduplicates unresolved capability gaps across sweeps',
    async run(ctx) {
      try {
        const root = ctx.universeRoot;
        const hostName = 'spot-aws-12221645-4d18b798';
        const host: HostFact = {
          host: hostName,
          roles: ['gate'],
          tags: ['billing:spot', 'role:gate'],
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

        let nowMs = Date.now();
        let rootScratchOk = true;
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
              preemptible: true,
              health: 'healthy',
              registryHealth: 'ready',
              registryState: 'active',
              roles: ['gate'],
              tags: ['billing:spot', 'role:gate'],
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
            arch: 'x86_64',
            bun: '1.4.2',
            node: 'v25.8.2',
            git: 'git version 2.43.0',
            tailnet: 'ok',
            repo: '/synthetic/work',
            modules: '/synthetic/work',
            native: 'ok',
            disk_free_kb: '209715200',
            root_free_kb: '209715200',
            mem_total_kb: '33554432',
            epoch: String(nowMs / 1000),
            root_scratch: rootScratchOk ? 'ok' : 'missing',
            data_disk: 'missing',
            gate_runtime: 'ok',
            gate_mirror: 'ok',
            pty_spawn: 'ok',
            unheld: 'ok',
            tailnet_name: 'ok',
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

        // 1. Spot gate host with root_disk + root_scratch satisfies B-PREGATE without a data_disk gap.
        const initial = await sweepReadiness(deps);
        assert.deepEqual(initial.results[0]?.capabilityGaps?.after, [], 'initial capabilityGaps.after');
        assert.equal(failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity').length, 0, 'initial failures');

        // 2. When root_scratch is lost across 5 consecutive sweeps, handoffGaps keeps count === 1 (never repeats to 5).
        rootScratchOk = false;
        for (let i = 0; i < 5; i++) {
          nowMs += 300_000;
          const sweep = await sweepReadiness(deps);
          assert.deepEqual(
            sweep.results[0]?.capabilityGaps?.after.find(g => g.bundle === 'B-PREGATE')?.missing,
            ['data_disk'],
            `sweep ${i} missing`,
          );
        }

        const pending = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity');
        assert.equal(pending.length, 1, 'pending.length');
        assert.equal(
          pending[0]?.line,
          `Capability gap ${hostName}/B-PREGATE: restore granted abilities and remeasure.`,
          'pending[0].line',
        );
        assert.equal(pending[0]?.count, 1, 'pending[0].count');

        const promoted: string[] = [];
        promoteRepeatFailures(root, nowMs, (_, cell) => promoted.push(cell.id));
        assert.deepEqual(promoted, [], 'promoted');

        // 3. Restoring root_scratch and remeasuring clears the gap and closes the open failure row.
        nowMs += 300_000;
        rootScratchOk = true;
        const restored = await sweepReadiness(deps);
        assert.deepEqual(restored.results[0]?.capabilityGaps?.after, [], 'restored capabilityGaps.after');

        assert.equal(restored.written, 1, `restored.written (writeFailed=${restored.writeFailed.join(',')})`);
        const actor = foldWorld(readResourceLedger(ledger), new Date(nowMs)).actors.find(a => a.host === hostName);
        const cap = (actor?.meta.capability ?? {}) as Record<string, { ok?: boolean }>;
        assert.equal(cap.root_scratch?.ok, true, 'cap.root_scratch.ok');
        const view = healBundleView({ ...host, readiness: actor?.meta.readiness as ReadinessRow | undefined, capability: actor?.meta.capability }, nowMs);
        assert.ok(view.bundles.includes('B-PREGATE'), 'Expected B-PREGATE bundle restored');

        const afterClose = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity');
        assert.equal(afterClose.length, 1, 'afterClose.length');
        assert.equal(afterClose[0]?.status, 'closed', 'afterClose[0].status');
        assert.equal(afterClose[0]?.closed, nowMs, 'afterClose[0].closed');

        ctx.recorder.event('spot-pregate-gap-proof', {
          host: hostName,
          pendingCount: pending[0]?.count,
          promoted: promoted.length,
          closedStatus: afterClose[0]?.status,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'FAIL-STRUCT-394A80C709F297416E5F-1902 proof failed');
      }
    },
  },
];
