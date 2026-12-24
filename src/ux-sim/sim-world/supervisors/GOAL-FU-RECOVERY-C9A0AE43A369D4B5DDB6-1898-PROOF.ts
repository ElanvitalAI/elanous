import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { loadFleetConductorPolicy, missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-C9A0AE43A369D4B5DDB6-1898-PROOF',
  title: 'Repair push after merging newer main does not count main files as outside target',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'repair-merged-main-'));
    try {
      const policy = loadFleetConductorPolicy();
      const remote = join(root, 'remote.git'), seed = join(root, 'seed');
      const git = (...args: string[]) => execFileSync('git', args, { cwd: seed, encoding: 'utf8' }).trim();
      mkdirSync(seed);
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      mkdirSync(join(seed, 'scripts'));
      writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
      git('add', '.'); git('commit', '-qm', 'base');
      const m0 = git('rev-parse', 'HEAD');

      // PR branch based on M0 with 4 target files (matching #48908 at 822f846784b0).
      git('checkout', '-q', '-b', 'owner');
      for (const f of ['t1', 't2', 't3', 't4']) writeFileSync(join(seed, f), 'owner\n');
      git('add', '.'); git('commit', '-qm', 'owner');
      const head = git('rev-parse', 'HEAD'), proposal = 'fleet/proposal-7-' + head.slice(0, 12);
      git('clone', '-q', '--bare', '.', remote);
      git('push', '-q', remote, 'HEAD:refs/pull/7/head');

      // Advance main (M1) with 4 new files after the PR was based on M0.
      git('checkout', '-q', 'main');
      for (const f of ['m1', 'm2', 'm3', 'm4']) writeFileSync(join(seed, f), 'main\n');
      git('add', '.'); git('commit', '-qm', 'advance main');
      git('push', '-q', remote, 'main:refs/heads/main');
      const m1 = git('rev-parse', 'HEAD');

      const guard = { pr: 7, owner: 'sim', branch: 'owner', proposal, head };
      const prompt = proposalGoalText('', 7, { ...guard, right: 'proposal', why: 'sim' }, policy.foreignPr);
      const publish = prompt.match(/`(git push [^`]+)`/)![1]!;
      const checkout = fleetMissionCheckoutScript({
        ...policy,
        placement: { ...policy.placement, remoteRepo: join(root, 'checkout'), repoUrl: remote },
      }, 7, join(root, 'absent'));

      // 1) Repair fixes t1 and merges newer main (M1) into its branch while repair-base stays pinned to M0.
      {
        const work = join(root, 'merged-main');
        mkdirSync(work);
        const script = missionLaunchScript({
          pathEnv: '', work, checkout, guard, command: `
            test -f t1 || exit 2
            echo "${m0}" > "$dir/repair-base"
            echo fixed >> t1
            git add t1 && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 3
            git fetch -q origin main || exit 3
            git -c user.name=sim -c user.email=sim@example.invalid merge -q --no-edit "${m1}" || exit 3
            gh() { echo "$@" > "$w/opened"; }
            ${publish} || exit 4
            test "$(cat "$dir/repair-base")" = "${m0}" || exit 5
            touch "$w/receipt.tmp"`,
        });
        const run = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
        ctx.recorder.event('repair.push', { mode: 'merged-main', status: run.status });
        assert.equal(run.status, 0, run.stderr);
        assert.equal(existsSync(join(work, 'opened')), true);
        assert.equal(git('ls-remote', remote, 'refs/heads/' + proposal) !== '', true);
      }

      // 2) Negative control: merging M1 AND adding 4 real outside files must still be refused.
      {
        git('push', '-q', remote, ':refs/heads/' + proposal);
        const work = join(root, 'merged-main-outside');
        mkdirSync(work);
        const script = missionLaunchScript({
          pathEnv: '', work, checkout, guard, command: `
            test -f t1 || exit 2
            echo "${m0}" > "$dir/repair-base"
            touch o1 o2 o3 o4
            git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm outside || exit 3
            git fetch -q origin main || exit 3
            git -c user.name=sim -c user.email=sim@example.invalid merge -q --no-edit "${m1}" || exit 3
            gh() { echo "$@" > "$w/opened"; }
            ${publish} || exit 4
            touch "$w/receipt.tmp"`,
        });
        const run = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
        ctx.recorder.event('repair.push', { mode: 'merged-main-outside', status: run.status });
        assert.equal(run.status, 4, run.stderr);
        assert.equal(existsSync(join(work, 'opened')), false);
        assert(readFileSync(join(work, 'diff-refused'), 'utf8').includes('outside target 4/3: o1, o2, o3, o4'));
      }

      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
