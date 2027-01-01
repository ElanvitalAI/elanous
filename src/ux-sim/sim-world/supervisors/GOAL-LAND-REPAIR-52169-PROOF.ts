import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures, promoteRepeatFailures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { capabilityGaps, handoffGaps, loadGapPolicy, type CapabilityGap } from '../../../kit/host-readiness/gap-loop.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { decideWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const SPOT_HOSTS = ['spot-aws-12221452-0f324dcd', 'spot-aws-12221645-4d18b798'] as const;

function makeFact(host: string, tier: 'spot' | 'fixed', passed: string[], now: number): HostFact {
  const readiness = {
    at: new Date(now).toISOString(),
    verdict: 'ready' as const,
    kind: 'relay' as const,
    passed,
    failed: [],
    reason: 'Synthetic measurement',
    repoLagH: 0,
  };
  return {
    host,
    roles: ['gate', 'test', 'test-shard'],
    paid: true,
    paidApproved: true,
    preemptible: tier === 'spot',
    tags: [`billing:${tier}`, 'role:gate', 'role:test', 'role:test-shard'],
    health: 'healthy',
    hq: false,
    source: 'ledger',
    state: 'active',
    priority: 0,
    ncpu: null,
    note: null,
    readiness,
    capability: healMeasurements(readiness, {}),
  };
}

function makeProbe(atMs: number, rootFreeKb: string): SshResult {
  return {
    status: 0,
    stderr: '',
    startMs: atMs,
    endMs: atMs,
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
      root_free_kb: rootFreeKb,
      disk_free_kb: rootFreeKb,
      mem_total_kb: '33554432',
      epoch: String(atMs / 1000),
      data_disk: 'missing',
      gate_runtime: 'ok',
      gate_mirror: 'ok',
      gate_mirror_main: '0123456789abcdef0123456789abcdef01234567',
      gate_mirror_main_epoch: String(atMs / 1000),
      gate_mirror_now: String(atMs / 1000),
      pty_spawn: 'ok',
      unheld: 'ok',
      tailnet_name: 'ok',
      work_tree: 'true',
      git_name: 'Synthetic',
      git_email: 'synthetic@example.invalid',
    }).map(([k, v]) => `${k}=${v}`).join('\n'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-52169-PROOF',
    title: 'Spot hosts satisfy B-SHARD and B-PREGATE via root_disk without repeating data_disk gaps, and one cause registers one cell',
    async run(ctx) {
      try {
        const root = ctx.universeRoot;
        const now = Date.parse('2026-12-23T09:00:00Z');
        const policy = loadReadinessPolicy();
        const contract = loadReadinessContract();
        const role = { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS };
        const gapPolicy = loadGapPolicy(root);
        const ledger = resourceLedgerPath(root);
        const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);

        // U1: inject the 4 capability gap records observed on the board (2 spot hosts x B-SHARD & B-PREGATE).
        let gapOffset = 0;
        for (const host of SPOT_HOSTS) {
          const gaps: CapabilityGap[] = [
            {
              host,
              tier: 'spot',
              bundle: 'B-SHARD',
              grants: ['test', 'test-shard'],
              missing: ['data_disk'],
              recipes: [{ id: 'runtime', checks: ['data_disk'], eta_min: 15, next: 'HEAL diagnoses the failed runtime probe, restores it, and remeasures.' }],
              unassigned: [],
            },
            {
              host,
              tier: 'spot',
              bundle: 'B-PREGATE',
              grants: ['gate'],
              missing: ['data_disk'],
              recipes: [{ id: 'runtime', checks: ['data_disk'], eta_min: 15, next: 'HEAL diagnoses the failed runtime probe, restores it, and remeasures.' }],
              unassigned: [],
            },
          ];
          for (const g of gaps) {
            await handoffGaps(root, host, [g], [], now - 14_400_000 + (++gapOffset) * 3_600_000);
          }
        }
        assert.equal(failures(root).filter(r => r.closed === undefined && r.by === 'HEAL').length, 4);

        // C1: real sweepReadiness on both spot hosts (roomy root_disk, no data_disk, no root_scratch) closes all 4 gaps.
        const hosts: HostFact[] = SPOT_HOSTS.map(host => ({
          ...makeFact(host, 'spot', [], now),
          readiness: undefined,
          capability: undefined,
        }));
        decideWorldEvents(ledger, () => SPOT_HOSTS.map(host => ({
          event: 'world-actor' as const,
          at: new Date(now - 10_000).toISOString(),
          by: 'sim',
          actor: {
            id: `vm:${host}`,
            kind: 'vm' as const,
            mode: 'owner' as const,
            host,
            state: 'ready',
            meta: {
              paid: true,
              paidApproved: true,
              preemptible: true,
              roles: ['gate', 'test', 'test-shard'],
              tags: ['billing:spot', 'role:gate', 'role:test', 'role:test-shard'],
              health: 'healthy',
            },
          },
        })));
        const t1 = now + 60_000;
        const sweep1 = await sweepReadiness({
          hosts,
          policy,
          role,
          done: null,
          now: () => new Date(t1),
          inboxRoot: root,
          ssh: async () => makeProbe(t1, '209715200'),
          writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, new Date(t1)),
        });
        ctx.recorder.event('spot.sweep1', {
          gaps: sweep1.results.map(r => ({ host: r.host, after: r.capabilityGaps?.after })),
        });
        for (const r of sweep1.results) {
          assert.deepEqual(r.capabilityGaps?.after ?? [], [], `${r.host} still has capability gaps`);
        }
        assert.equal(failures(root).filter(r => r.closed === undefined && r.by === 'HEAL').length, 0,
          `open HEAL gaps remain after sweep (written=${sweep1.written}, writeFailed=${JSON.stringify(sweep1.writeFailed)})`);

        // Spot host with roomy root_disk satisfies B-SHARD and B-PREGATE in capabilityView.
        const spotReady = makeFact(SPOT_HOSTS[0], 'spot', ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'root_disk'], t1);
        const view = capabilityView(spotReady, t1);
        assert.ok(view.bundles.includes('B-SHARD'), 'spot missing B-SHARD');
        assert.ok(view.bundles.includes('B-PREGATE'), 'spot missing B-PREGATE');

        // Re-sweep never reopens the gaps.
        const t2 = t1 + 60_000;
        await sweepReadiness({
          hosts,
          policy,
          role,
          done: null,
          now: () => new Date(t2),
          inboxRoot: root,
          ssh: async () => makeProbe(t2, '209715200'),
          writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, new Date(t2)),
        });
        assert.equal(failures(root).filter(r => r.closed === undefined && r.by === 'HEAL').length, 0);

        // Edges: honest refusals remain refused.
        // 1) Spot host with root_disk below floor still reports missing data_disk.
        const lowSpot = makeFact('spot-low-root', 'spot', ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn'], t2);
        const lowGaps = capabilityGaps(lowSpot, t2, gapPolicy);
        assert.deepEqual(lowGaps.find(g => g.bundle === 'B-SHARD')?.missing, ['data_disk']);
        assert.deepEqual(lowGaps.find(g => g.bundle === 'B-PREGATE')?.missing, ['data_disk']);

        // 2) Fixed VM with root_disk + root_scratch but no data_disk still reports missing data_disk.
        const fixedVm = makeFact('fixed-no-data', 'fixed', ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'root_disk', 'root_scratch'], t2);
        const fixedGaps = capabilityGaps(fixedVm, t2, gapPolicy);
        assert.deepEqual(fixedGaps.find(g => g.bundle === 'B-SHARD')?.missing, ['data_disk']);
        assert.deepEqual(fixedGaps.find(g => g.bundle === 'B-PREGATE')?.missing, ['data_disk']);

        // One cell per cause: multiple hosts/bundles or commits with the same cause register only ONE structural cell.
        const dedupRoot = join(root, 'dedup');
        mkdirSync(dedupRoot, { recursive: true });
        let dedupOffset = 0;
        for (const host of SPOT_HOSTS) {
          for (const [bundle, grants] of [['B-SHARD', ['test', 'test-shard']], ['B-PREGATE', ['gate']]] as const) {
            const baseAt = now - 40_000_000 + (++dedupOffset) * 7_200_000;
            for (let i = 0; i < min; i++) {
              recordFailure(`Capability gap ${host}/${bundle}: restore granted abilities and remeasure.`, {
                kind: 'host',
                ref: 'fleet-capacity',
                by: 'HEAL',
                evidence: JSON.stringify({ host, tier: 'spot', bundle, grants: [...grants], missing: ['data_disk'] }),
              }, dedupRoot, baseAt + i * 1000);
            }
          }
        }
        for (const head of ['a1b2c3d', 'e4f5a6b']) {
          for (let i = 0; i < min; i++) {
            recordFailure('gate failed at commit ' + head, {
              kind: 'pr',
              ref: '#100',
              head,
              by: 'GATE',
              evidence: 'same diagnostic',
            }, dedupRoot, now + i * 1000);
          }
        }
        for (let i = 0; i < min; i++) {
          recordFailure('gate failed at commit f7e8d9c', {
            kind: 'pr',
            ref: '#101',
            head: 'f7e8d9c',
            by: 'GATE',
            evidence: 'same diagnostic',
          }, dedupRoot, now + i * 1000);
        }
        const registered: string[] = [];
        const promoted = promoteRepeatFailures(dedupRoot, now + 100_000, (_, cell) => { registered.push(cell.id); });
        ctx.recorder.event('dedup.promoted', { promoted, registered });
        assert.equal(registered.length, 3, `expected 1 host-gap cell + 2 pr cells (one per PR), got ${JSON.stringify(registered)}`);
        assert.equal(promoted.length, 3);
        const hostRows = failures(dedupRoot).filter(r => r.kind === 'host');
        assert.equal(hostRows.length, 4);
        assert.equal(new Set(hostRows.map(r => r.structCell)).size, 1, 'all 4 host rows must share 1 structCell');
        const pr100Rows = failures(dedupRoot).filter(r => r.kind === 'pr' && r.ref === '#100');
        assert.equal(pr100Rows.length, 2);
        assert.equal(new Set(pr100Rows.map(r => r.structCell)).size, 1, 'both PR #100 commit rows must share 1 structCell');
        const pr101Rows = failures(dedupRoot).filter(r => r.kind === 'pr' && r.ref === '#101');
        assert.equal(pr101Rows.length, 1);
        assert.ok(pr101Rows[0]!.structCell, 'PR #101 must receive its own structCell');
        assert.notEqual(pr101Rows[0]!.structCell, pr100Rows[0]!.structCell, 'PR #101 must not share PR #100 structCell');

        // Idempotent re-run registers nothing new.
        const second: string[] = [];
        promoteRepeatFailures(dedupRoot, now + 110_000, (_, cell) => { second.push(cell.id); });
        assert.equal(second.length, 0);

        return { ok: true };
      } catch (error) {
        return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
      }
    },
  },
];
