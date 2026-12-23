// FAIL-STRUCT-99AAF47C267884C8AE6E-804 — Fixed host B-FLEET capability gap does not repeat-escalate across sweeps and closes on restoration
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-99AAF47C267884C8AE6E-804',
    title: 'Fixed host B-FLEET capability gap does not repeat-escalate across sweeps and closes on restoration',
    async run(ctx) {
      const root = ctx.universeRoot;
      const ledger = resourceLedgerPath(root);
      let nowMs = Date.UTC(2026, 11, 22, 8, 0, 0);
      const now = () => new Date(nowMs);

      const host: HostFact = {
        host: 'aws9',
        roles: ['hand'],
        tags: ['billing:fixed', 'role:hand'],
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

      let dataDiskOk = false;
      const probe = (): SshResult => ({
        status: 0,
        stderr: '',
        startMs: nowMs,
        endMs: nowMs,
        stdout: Object.entries({
          os: 'Linux',
          arch: 'x86_64',
          bun: '1.3.4',
          node: 'v25.8.2',
          git: 'git version 2.43.0',
          tailnet: 'ok',
          repo: '/synthetic/work',
          modules: '/synthetic/work',
          native: 'ok',
          disk_free_kb: '209715200',
          mem_total_kb: '33554432',
          epoch: String(nowMs / 1000),
          data_disk: dataDiskOk ? 'ok' : 'missing',
          remote_peer: 'ok',
          relay_session: 'ok',
          brain_auth: 'ok',
          work_tree: 'true',
          git_name: 'Worker',
          git_email: 'worker@example.invalid',
          eln_version: '0.4.24',
        })
          .map(([k, v]) => `${k}=${v}`)
          .join('\n'),
      });

      const policy = loadReadinessPolicy();
      const sweepOnce = () =>
        sweepReadiness({
          hosts: [host],
          policy,
          role: { hqVersion: '0.4.24', maxPatchLag: 1 },
          done: null,
          now,
          inboxRoot: root,
          ssh: async () => probe(),
          writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, now()),
        });

      // 1. Repeat readiness sweeps while aws9/B-FLEET is missing data_disk must keep count=1 and never promote FAIL-STRUCT.
      let lastSweep = await sweepOnce();
      for (let i = 1; i < 5; i++) {
        nowMs += 15 * 60_000;
        lastSweep = await sweepOnce();
      }
      const gapAfter = lastSweep.results[0]?.capabilityGaps?.after ?? [];
      const openRows = failures(root).filter(
        r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity',
      );
      const promoted: string[] = [];
      promoteRepeatFailures(root, nowMs, (_, cell) => {
        promoted.push(cell.id);
      });

      if (
        gapAfter.length !== 1 ||
        gapAfter[0]?.bundle !== 'B-FLEET' ||
        gapAfter[0]?.tier !== 'fixed' ||
        gapAfter[0]?.missing.join(',') !== 'data_disk'
      ) {
        return simWorldFailure(JSON.stringify(gapAfter), 'expected single fixed-tier B-FLEET data_disk gap');
      }
      if (openRows.length !== 1 || openRows[0]?.count !== 1 || promoted.length !== 0) {
        return simWorldFailure(
          JSON.stringify({ openRows, promoted }),
          'unchanged open capability gap inflated count or promoted FAIL-STRUCT',
        );
      }

      // 2. Restoring data_disk and remeasuring closes the open failure and restores B-FLEET capability.
      dataDiskOk = true;
      nowMs += 15 * 60_000;
      const restoredSweep = await sweepOnce();
      const closedRows = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity');
      const actor = foldWorld(readResourceLedger(ledger), now()).actors.find(a => a.host === 'aws9');
      const cap = (actor?.meta.capability as Record<string, { ok: boolean }> | undefined)?.data_disk;

      if (
        (restoredSweep.results[0]?.capabilityGaps?.after.length ?? -1) !== 0 ||
        closedRows.length !== 1 ||
        closedRows[0]?.closed === undefined ||
        cap?.ok !== true
      ) {
        return simWorldFailure(
          JSON.stringify({ restoredAfter: restoredSweep.results[0]?.capabilityGaps?.after, closedRows, cap }),
          'restored data_disk did not close the HEAL gap or record capability',
        );
      }

      // 3. A genuine recurrence after closure opens a fresh incident with count=1.
      dataDiskOk = false;
      nowMs += 15 * 60_000;
      await sweepOnce();
      const reopened = failures(root).filter(
        r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity',
      );
      if (reopened.length !== 1 || reopened[0]?.count !== 1) {
        return simWorldFailure(JSON.stringify(reopened), 'recurrence after closure did not open a fresh row');
      }

      ctx.recorder.event('gap-dedupe', {
        openCount: openRows[0]!.count,
        promoted: promoted.length,
        closedAt: closedRows[0]!.closed,
        reopenedCount: reopened[0]!.count,
      });
      return { ok: true };
    },
  },
];
