import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, withDiskLine, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { repairs } from '../../../kit/host-readiness/normalize.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'spot-aws-12221452-0f324dcd';
const LINE = `Capability gap ${HOST}/B-PREGATE: restore granted abilities and remeasure.`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-8F287FD90EDE0F9EC3F5-1814-PROOF',
    title: 'Spot gate host restores missing work folder via spot-kit and clears B-PREGATE data_disk gap',
    async run(ctx) {
      try {
        const root = ctx.universeRoot;
        const home = join(root, 'spot-home');
        mkdirSync(home, { recursive: true });
        const ledger = resourceLedgerPath(root);
        const policy = loadReadinessPolicy();
        const spotPolicy = loadSpotPolicy();
        const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
        const diskProbe = resourceProbes.find(p => p.includes('root_scratch=ok'))!;

        const spotGate: HostFact = {
          host: HOST,
          roles: ['gate'],
          tags: ['role:gate', 'billing:spot'],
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

        let time = Date.parse('2026-12-22T14:52:00Z');
        const now = () => new Date(time);
        recordWorldEvents([{
          event: 'world-actor',
          at: now().toISOString(),
          by: 'sim',
          actor: {
            id: `vm:${HOST}`,
            kind: 'vm',
            mode: 'owner',
            host: HOST,
            meta: { roles: ['gate'], tags: ['role:gate', 'billing:spot'], paid: true, paidApproved: true, preemptible: true, health: 'healthy' },
          },
        }], ledger);
        const probeDisk = () => {
          const wrapper = `
            df() {
              case "$2" in
                /) printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nroot 220000000 10000000 209715200 5%% /\\n';;
                "$HOME/fleet-work") [ -d "$HOME/fleet-work" ] && printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nroot 220000000 10000000 209715200 5%% /\\n' || return 1;;
                *) printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nroot 220000000 10000000 209715200 5%% /\\n';;
              esac
            }
            ${diskProbe}
          `;
          return spawnSync('sh', ['-c', wrapper], {
            encoding: 'utf8',
            env: { ...process.env, HOME: home, TMPDIR: home },
          }).stdout.trim();
        };

        const spotFloorKb = withDiskLine(policy, spotGate).minFreeGb * 1048576;
        const makeProbe = (gateRuntime: boolean, diskLines: string) => {
          time += 1000;
          const base: Record<string, string> = {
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
            root_free_kb: existsSync(join(home, 'fleet-work')) ? '209715200' : String(spotFloorKb - 1),
            mem_total_kb: '33554432',
            epoch: String(time / 1000),
            gate_runtime: gateRuntime ? 'ok' : 'missing',
            gate_mirror: 'ok',
            gate_mirror_main: 'a'.repeat(40),
            gate_mirror_main_epoch: String(time / 1000),
            gate_mirror_now: String(time / 1000),
            pty_spawn: 'ok',
            unheld: 'ok',
            tailnet_name: 'ok',
            work_tree: 'true',
            origin_url: 'git@github.com:joosung80/elanous-agent.git',
            git_name: 'Synthetic',
            git_email: 'synthetic@example.invalid',
            eln_version: '0.4.24',
          };
          const stdout = Object.entries(base).map(([k, v]) => `${k}=${v}`).join('\n') + (diskLines ? `\n${diskLines}` : '');
          return { status: 0, stderr: '', stdout, startMs: time, endMs: time };
        };

        const baseDeps: SweepDeps = {
          hosts: [spotGate],
          policy,
          role: { hqVersion: null, maxPatchLag: 0, mirrorMaxMainAgeS: loadReadinessContract().mirrorMaxMainAgeS },
          done: null,
          now,
          inboxRoot: root,
          writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, now()),
          ssh: async () => makeProbe(true, probeDisk()),
        };

        // U1: Inject the repeated failure (spot host missing ~/fleet-work, no repair applied).
        for (let i = 0; i < min; i++) {
          time += 300_000;
          const report = await sweepReadiness(baseDeps);
          const gaps = report.results[0]?.capabilityGaps?.after ?? [];
          assert.deepEqual(gaps.find(g => g.bundle === 'B-PREGATE')?.missing, ['base', 'data_disk']);
          assert.deepEqual(report.results[0]?.failed, ['disk']);
        }
        const openBefore = failures(root).filter(r => r.line === LINE);
        assert.equal(openBefore.length, 1);
        assert.equal(openBefore[0]!.count, 1);
        assert.equal(openBefore[0]!.closed, undefined);

        // C1: Repair via spot-kit + remeasure restores B-PREGATE and closes the open capability gap.
        const applied: string[] = [];
        const apply: SweepDeps['apply'] = async (action) => {
          applied.push(action);
          if (action !== 'spot-kit') return false;
          const args = catchupArg(spotPolicy, null, null);
          assert.equal(args.workDir, '~/fleet-work');
          mkdirSync(join(home, 'fleet-work'), { recursive: true });
          return true;
        };

        time += 300_000;
        const repaired = await sweepReadiness({ ...baseDeps, apply });
        assert.deepEqual(applied, ['spot-kit']);
        assert.ok(repaired.results[0]?.actions?.includes('spot-kit:applied'));
        assert.ok(!repaired.results[0]?.actions?.includes('verification:failed'));
        assert.equal(existsSync(join(home, 'fleet-work')), true);
        assert.deepEqual(repaired.results[0]?.capabilityGaps?.after, []);

        assert.equal(repaired.written, 1, JSON.stringify({ written: repaired.written, writeFailed: repaired.writeFailed, outcome: repaired.results[0]?.outcome }));
        const meta = foldWorld(readResourceLedger(ledger), now()).actors.find(a => a.host === HOST)?.meta;
        const view = capabilityView({ ...spotGate, readiness: meta?.readiness as ReadinessRow, capability: meta?.capability }, time);
        assert.ok(view.bundles.includes('B-PREGATE'));
        assert.ok(view.roles.includes('gate'));

        const closedAfter = failures(root).filter(r => r.id === openBefore[0]!.id);
        assert.equal(closedAfter[0]?.status, 'closed');
        assert.ok(closedAfter[0]?.proof?.startsWith(`host ready ${HOST}/B-PREGATE measured `));

        // Follow-up sweep stays green without re-running spot-kit or refiling the gap.
        time += 300_000;
        const follow = await sweepReadiness({ ...baseDeps, apply });
        assert.equal(applied.length, 1);
        assert.equal(follow.results[0]?.actions, undefined);
        assert.deepEqual(follow.results[0]?.capabilityGaps?.after, []);
        assert.equal(failures(root).filter(r => r.line === LINE && r.closed === undefined).length, 0);

        // Edge 1: Independent capability defect (gate_runtime missing while root_scratch=ok) is still detected and does not loop spot-kit.
        time += 300_000;
        const runtimeMissing = await sweepReadiness({
          ...baseDeps,
          ssh: async () => makeProbe(false, probeDisk()),
        });
        assert.deepEqual(runtimeMissing.results[0]?.capabilityGaps?.after.find(g => g.bundle === 'B-PREGATE')?.missing, ['gate_runtime']);
        assert.equal(repairs(spotGate, runtimeMissing.results[0]!).includes('spot-kit'), false);

        // Edge 2: A spot host with data_disk=ok (separate data volume) and root_scratch=failed does not trigger spot-kit.
        time += 300_000;
        const separateData = await sweepReadiness({
          ...baseDeps,
          ssh: async () => makeProbe(true, 'data_disk=ok'),
        });
        assert.deepEqual(separateData.results[0]?.capabilityGaps?.after, []);
        assert.deepEqual(repairs(spotGate, separateData.results[0]!), []);

        ctx.recorder.event('fail-struct-8f287fd90ede0f9ec3f5-1814', {
          preFixCount: min,
          applied,
          bundles: view.bundles,
          roles: view.roles,
          closedStatus: closedAfter[0]?.status,
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, costUsd: 0, timeMs: 10 });
        return { ok: true };
      } catch (err) {
        return simWorldFailure(err instanceof Error ? (err.stack ?? err.message).replace(/\n/g, ' | ') : String(err));
      }
    },
  },
];
