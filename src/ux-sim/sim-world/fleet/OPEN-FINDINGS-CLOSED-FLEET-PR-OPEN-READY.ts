// Exercise the child-harness delivery entry, observing only the external PR-opening boundary.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { workerFleetPolicyPath, type FleetDriverPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-FLEET-PR-OPEN-READY',
  title: 'Child-harness delivery opens ready only with its own pregate proof',
  async run(ctx) {
    ctx.readProduct("src/worker/fleet-child-harness.ts");
    ctx.readProduct("src/worker/capsule-salvage-push.ts");
    const root = join(ctx.universeRoot, `delivery-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const originalPolicy = workerFleetPolicyPath();
    const policyPath = join(root, 'worker-fleet.yaml');
    // Exercise the supported per-capsule pregate configuration, rather than the outer-only default.
    writeFileSync(policyPath, readFileSync(originalPolicy, 'utf8').replace('capsule_outer_checks_only: true', 'capsule_outer_checks_only: false'));
    for (const name of ['capsule-rules-gate.yaml', 'capsule-background-wait.yaml', 'capsule-repair-target.yaml', 'capsule-salvage-push.yaml']) {
      copyFileSync(join(originalPolicy, '..', name), join(root, name));
    }
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh',
      runtimes: { sh: ['sh', '-c', 'echo change > tracked.txt && printf \'%s\\n\' \'{"sessionId":"S1","reply":"CHILD_HARNESS_END done finished"}\''] },
      cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ELANOUS_UNIVERSE_HEAD_SHA' && k !== 'ELANOUS_UNIVERSE_PATCH_HASH'));
    for (const mode of ['green', 'missing'] as const) {
      const dir = join(root, mode), repo = join(dir, 'repo'), remote = join(dir, 'remote.git');
      mkdirSync(dir, { recursive: true });
      git(dir, 'init', '--bare', '-q', remote);
      git(dir, 'clone', '-q', remote, repo);
      writeFileSync(join(repo, 'tracked.txt'), 'base\n');
      git(repo, 'add', 'tracked.txt'); git(repo, 'commit', '-q', '-m', 'base');
      git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
      git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
      const opened: Array<{ draft?: boolean; body: string; head: string }> = [];
      let gateCalls = 0;
      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost,
        openDraftPr: (_cwd, pr) => { opened.push(pr); return 'https://example.invalid/pull/901'; },
      }, {
        policyPath, salvagePushPolicy: loadSalvagePushPolicy(originalPolicy), shipToHqPolicy: null, rulesGatePolicy: null, env,
        afterDone: mode === 'missing' ? null : async (checkout, head) => {
          gateCalls++;
          if (git(checkout, 'rev-parse', 'HEAD').trim() !== head || git(checkout, 'status', '--porcelain').trim()) throw new Error('pregate head not clean');
          return { state: 'ready', host: 'sim-host', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate GREEN' };
        },
      });
      const spawned = await driver.spawn({ goal: 'Deliver completed work', owner: 'sim', params: { repo } }, policy, () => {});
      await driver.cleanup!(spawned.ref, policy);
      const pr = opened[0];
      if (opened.length !== 1 || !pr) return simWorldFailure(`${mode}: expected one PR request, got ${opened.length}`, 'pr-count');
      if (mode === 'green' && (gateCalls !== 1 || pr.draft !== false || !pr.body.includes('Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on sim-host)'))) {
        return simWorldFailure(`green: gateCalls=${gateCalls}, request=${JSON.stringify(pr)}`, 'green-request');
      }
      if (mode === 'missing' && (gateCalls !== 0 || pr.draft !== true || !pr.body.includes('Draft reason: no pregate receipt yet'))) {
        return simWorldFailure(`missing: gateCalls=${gateCalls}, request=${JSON.stringify(pr)}`, 'missing-request');
      }
      const pushed = git(remote, 'rev-parse', `refs/heads/${pr.head}`).trim();
      if (!/^[a-f0-9]{40}$/.test(pushed)) return simWorldFailure(`${mode}: missing pushed head`, 'missing-head');
    }
    ctx.recorder.event('fleet.pr-delivery-pregate', { ok: true });
    return { ok: true };
  },
}];
