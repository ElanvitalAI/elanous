import { deepStrictEqual, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import type { SshPort } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { permFact, roomy, world } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'msb1-origin-sim';

function makeFixedFact(over: Partial<HostFact> = {}): HostFact {
  return permFact(HOST, {
    paid: true,
    paidApproved: true,
    tags: ['billing:fixed', 'role:gate', 'role:test', 'role:test-shard', 'role:hand'],
    ...over,
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ORIGIN-REMOTE-READY',
  title: 'Hold a host whose implementation checkout lost origin, restore origin via liveApply, and admit on re-probe',
  async run(ctx) {
    try {
      const now = new Date();
      const epoch = Math.floor(now.getTime() / 1000);
      const policy = loadReadinessPolicy();
      const expectedOrigin = loadFleetConductorPolicy().placement.repoUrl;
      const remoteHome = join(ctx.universeRoot, 'remote-home');
      rmSync(remoteHome, { recursive: true, force: true });
      const checkoutDir = join(remoteHome, policy.repoPaths[0]!);
      mkdirSync(checkoutDir, { recursive: true });
      mkdirSync(join(checkoutDir, 'node_modules'), { recursive: true });

      const runGit = (args: string[]) => {
        const res = spawnSync('git', ['-C', checkoutDir, ...args], {
          encoding: 'utf8',
          env: { ...process.env, HOME: remoteHome },
        });
        if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
        return res.stdout.trim();
      };
      runGit(['init', '-q']);
      runGit(['config', 'user.name', 'Sim Worker']);
      runGit(['config', 'user.email', 'sim@example.invalid']);
      runGit(['commit', '--allow-empty', '-q', '-m', 'init']);
      // Simulate origin disappearing from the shared implementation checkout.
      runGit(['remote', 'add', 'origin', expectedOrigin]);
      runGit(['remote', 'remove', 'origin']);

      const ledger: { row?: ReadinessRow } = {};
      let probeCalls = 0;
      let originReply: string | undefined;

      const ssh: SshPort = async (target, script) => {
        deepStrictEqual(target, HOST);
        if (script.includes('origin_url=')) {
          probeCalls += 1;
          const gitLines = script
            .split('\n')
            .filter(l => l.includes('repo=$R') || l.includes('origin_url=') || l.includes('git_shared_stray=') || l.includes('head_epoch='));
          const probed = spawnSync('bash', ['-c', gitLines.join('\n')], {
            env: { ...process.env, HOME: remoteHome },
            encoding: 'utf8',
          });
          ok(probed.status === 0, `probe git lines failed: ${probed.stderr}`);
          const base = {
            tailnet: 'ok', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0',
            modules: checkoutDir, native: 'ok',
            disk_free_kb: '209715200', mem_total_kb: '33554432', root_free_kb: '209715200',
            tailnet_name: 'ok', data_disk: 'ok', gate_runtime: 'ok', gate_mirror: 'ok', pty_spawn: 'ok',
            brain_auth: 'ok', remote_peer: 'ok', impl_role: 'ok', worker_identity: 'ok',
            gh: 'ok', codex: 'ok', eln_version: '0.4.25', hq_generation: '1', epoch: String(epoch),
          };
          const prefix = Object.entries(base).map(([k, v]) => `${k}=${v}`).join('\n');
          const lines = originReply === undefined ? probed.stdout : probed.stdout.replace(/^origin_url=.*$/m, originReply);
          return { status: 0, stdout: `${prefix}\n${lines}`, stderr: '', startMs: now.getTime(), endMs: now.getTime() };
        }
        const applied = spawnSync('bash', ['-c', script], {
          env: { ...process.env, HOME: remoteHome },
          encoding: 'utf8',
        });
        return {
          status: applied.status,
          stdout: applied.stdout,
          stderr: applied.stderr,
          startMs: now.getTime(),
          endMs: now.getTime(),
        };
      };

      const checkPlacement = (stage: string, expected: string[]) => {
        const facts = { ...world([makeFixedFact({ readiness: ledger.row })]), retryHosts: [] };
        const admitted = hostsFor('ta-launch', { facts, capacity: null, probe: roomy, hqOwn: () => 1 });
        ctx.recorder.event('host.placement', { stage, admitted, passed: ledger.row?.passed, failed: ledger.row?.failed });
        deepStrictEqual(admitted, expected, stage);
      };

      const writeRows = (rows: readonly { host: string; row: ReadinessRow }[]) => {
        deepStrictEqual(rows.map(r => r.host), [HOST]);
        ledger.row = rows[0]!.row;
        return 1;
      };

      // 1. Check-only sweep with origin missing: work_tree fails -> implementation placement (ta-launch) refuses the host.
      await sweepStep(ctx.universeRoot, {
        hosts: [makeFixedFact()],
        now: () => now,
        tipEpoch: epoch,
        tabRoots: { root: ctx.universeRoot, seatRoot: ctx.universeRoot },
        ssh,
        writeRows,
      });
      ok(ledger.row && !ledger.row.passed?.includes('work_tree'), 'work_tree must fail when origin is missing');
      checkPlacement('origin-missing', []);

      // An incomplete or unknown observation cannot admit the host either.
      for (const reply of ['', 'origin_url', 'origin_url=unknown']) {
        originReply = reply;
        await sweepStep(ctx.universeRoot, {
          hosts: [makeFixedFact()], now: () => now, tipEpoch: epoch,
          tabRoots: { root: ctx.universeRoot, seatRoot: ctx.universeRoot }, ssh, writeRows,
        });
        checkPlacement(`origin-unmeasured:${reply}`, []);
      }
      originReply = undefined;

      // 2. Sweep with liveApply enabled: restores origin to fleet.placement.repoUrl and re-probes -> host is admitted again.
      const res = await sweepStep(ctx.universeRoot, {
        hosts: [makeFixedFact()],
        now: () => now,
        tipEpoch: epoch,
        tabRoots: { root: ctx.universeRoot, seatRoot: ctx.universeRoot },
        ssh,
        apply: liveApply(policy, ssh, remoteHome),
        writeRows,
      });
      deepStrictEqual(res.unverified, [], 'repair verification must succeed');
      deepStrictEqual(runGit(['remote', 'get-url', 'origin']), expectedOrigin);
      ok(ledger.row?.passed?.includes('work_tree'), 'work_tree must pass after origin restore');
      checkPlacement('origin-restored', [HOST]);
      ok(probeCalls >= 3, 'must probe before and after repair');

      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
