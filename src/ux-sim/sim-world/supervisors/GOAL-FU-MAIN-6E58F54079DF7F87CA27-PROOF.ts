import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { missionScratchProbe, registerMissionScratch } from '../../../agent-mission/mission-scratch.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-6E58F54079DF7F87CA27-PROOF',
  title: 'Readiness sweep files HEAL only for oversized stale orphan scratch',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'scratch');
    mkdirSync(root, { recursive: true });
    const policy = { ...loadReadinessPolicy(), scratchMaxMiB: 1 };
    const role = { hqVersion: '1.2.3', maxPatchLag: 0, mirrorMaxMainAgeS: 3600 };
    const host = 'sim-scratch-host';
    const probe = missionScratchProbe(policy.scratchHours);
    const sweep = () => sweepReadiness({ policy, role, done: null, now: () => new Date(), inboxRoot: root, writeRows: rows => rows.length,
      hosts: [{ host, tags: ['role:hand'], roles: [], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 1, note: null, source: 'ledger' }],
      ssh: async (_, script) => {
        if (!script.includes(probe)) throw new Error('readiness did not request the scratch probe');
        const scratch = execFileSync('sh', ['-c', probe.replace('"/tmp"', 'process.cwd()')], { cwd: root, encoding: 'utf8' });
        const now = Date.now();
        const stdout = scratch + Object.entries({ epoch: String(now / 1000), tailnet: 'ok', bun: 'synthetic', node: `v${policy.nodeMinMajor}.0.0`,
          git: 'synthetic', repo: root, modules: root, native: 'ok', disk_free_kb: '209715200', mem_total_kb: '33554432',
          work_tree: 'true', git_name: 'Synthetic', git_email: 'synthetic@example.invalid', gh: 'synthetic', codex: 'synthetic',
          remote_peer: 'ok', data_disk: 'ok', brain_login: 'ok', eln_version: '1.2.3', origin_url: 'https://example.invalid/repo.git',
          root_free_kb: '209715200', tailnet_name: 'ok', unheld: 'ok', gate_role: 'ok', gate_mirror: 'ok',
          gate_mirror_main: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', gate_mirror_main_epoch: '1000', gate_mirror_now: '1001', pty_spawn: 'ok',
        }).map(([key, value]) => `${key}=${value}`).join('\n');
        return { status: 0, stdout, stderr: '', startMs: now, endMs: now };
      } });
    const old = new Date(Date.now() - (policy.scratchHours + 1) * 3600000);
    const live = registerMissionScratch('live-scene', root);
    writeFileSync(join(live.path, 'copy'), Buffer.alloc(2 ** 21, 1));
    utimesSync(live.path, old, old);
    const orphan = registerMissionScratch('orphan-scene', root);
    const path = join(root, basename(orphan.path).replace(`-${process.pid}-`, '-2147483647-'));
    renameSync(orphan.path, path);
    utimesSync(path, old, old);
    await sweep();
    writeFileSync(join(path, 'copy'), Buffer.alloc(2 ** 21, 1));
    await sweep();
    const before = failures(root).length;
    utimesSync(path, old, old);
    const report = await sweep();
    await sweep();
    const rows = failures(root);
    const observed = { before, staleKiB: report.results[0]?.staleMissionScratchKiB, rows: rows.map(r => ({ kind: r.kind, ref: r.ref, by: r.by, count: r.count })), orphanExists: existsSync(path), liveExists: existsSync(live.path) };
    recorder.event('scratch-readiness', observed);
    if (before !== 0 || !(observed.staleKiB && observed.staleKiB > 1024) || rows.length !== 1 || rows[0]?.kind !== 'host' || rows[0]?.ref !== 'sim-scratch-host' || rows[0]?.by !== 'HEAL' || rows[0]?.count !== 2 || !observed.orphanExists || !observed.liveExists) {
      return simWorldFailure('readiness scratch contract mismatch', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
