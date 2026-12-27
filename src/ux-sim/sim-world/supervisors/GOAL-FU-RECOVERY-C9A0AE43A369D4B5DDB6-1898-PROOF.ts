import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { loadFleetConductorPolicy, missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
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

      // Exercise the installed Git hook itself with a configured repair remote
      // distinct from origin, which deliberately remains stale.
      {
        const work = join(root, 'hook-checkout');
        execFileSync('git', ['clone', '-q', remote, work]);
        const runGit = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim();
        runGit('config', 'user.name', 'sim'); runGit('config', 'user.email', 'sim@example.invalid');
        runGit('fetch', '-q', 'origin', 'refs/pull/7/head:refs/heads/repair');
        runGit('checkout', '-q', 'repair');
        writeFileSync(join(work, 't1'), 'owner\nfixed\n');
        runGit('add', 't1'); runGit('commit', '-qm', 'fix');
        runGit('merge', '-q', '--no-edit', m1);
        const hooks = installCapsulePush(work)!;
        writeFileSync(join(hooks, 'repair-head'), head);
        writeFileSync(join(hooks, 'repair-base'), m0);
        const settings = JSON.parse(readFileSync(join(hooks, 'settings.json'), 'utf8')) as { repairRemote: string };
        // Model a capsule configured to repair from a named upstream; the hook
        // reads this same installed setting in production.
        settings.repairRemote = 'repair-upstream';
        writeFileSync(join(hooks, 'settings.json'), JSON.stringify(settings));
        runGit('remote', 'add', settings.repairRemote, remote);
        runGit('fetch', '-q', settings.repairRemote, 'main');
        runGit('update-ref', 'refs/remotes/origin/main', m0);
        const pushed = spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/hook-proof'], { cwd: work, encoding: 'utf8', timeout: 30000 });
        ctx.recorder.event('repair.installed-hook', { status: pushed.status, stderr: pushed.stderr });
        const refusal = existsSync(join(hooks, 'diff-refused')) ? readFileSync(join(hooks, 'diff-refused'), 'utf8') : '';
        assert.equal(pushed.status, 0, `expected installed repair hook to accept merged main; observed status ${pushed.status}: ${refusal || pushed.stderr}`);
        assert.equal(runGit('ls-remote', 'origin', 'refs/heads/hook-proof').split('\t')[0], runGit('rev-parse', 'HEAD'), 'expected accepted repair to reach remote');
        for (const name of ['o1', 'o2', 'o3', 'o4']) writeFileSync(join(work, name), 'outside\n');
        runGit('add', '.'); runGit('commit', '-qm', 'outside');
        const outside = spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/hook-proof'], { cwd: work, encoding: 'utf8', timeout: 30000 });
        const outsideReason = existsSync(join(hooks, 'diff-refused')) ? readFileSync(join(hooks, 'diff-refused'), 'utf8') : '';
        assert.notEqual(outside.status, 0, `expected installed hook to refuse four real outside files; observed status ${outside.status}`);
        assert.match(outsideReason, /outside target 4\/3: o1, o2, o3, o4/, `expected actual outside files named; observed ${outsideReason}`);
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
