import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { loadFleetConductorPolicy, missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AE6EE6B584C7E4D2B2CB-18284-PROOF',
  title: 'Repair checkout preserves pinned base ancestry',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-ancestry-'));
    try {
      const seed = join(root, 'seed'), remote = join(root, 'remote.git');
      mkdirSync(seed);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: seed, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      git('commit', '-qm', 'common', '--allow-empty');
      git('branch', 'owner');
      mkdirSync(join(seed, 'scripts'));
      writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
      writeFileSync(join(seed, 'main-file'), 'main\n');
      git('add', '.'); git('commit', '-qm', 'main advances');
      const main = git('rev-parse', 'HEAD');
      git('clone', '-q', '--bare', '.', remote);
      git('switch', '-q', 'owner');
      writeFileSync(join(seed, 'target'), 'owner\n');
      git('add', '.'); git('commit', '-qm', 'owner change');
      const head = git('rev-parse', 'HEAD');
      git('push', '-q', remote, 'HEAD:refs/pull/7/head');
      const policy = loadFleetConductorPolicy();
      const proposal = 'fleet/proposal-7-' + head.slice(0, 12);
      const guard = { pr: 7, owner: 'sim', branch: 'owner', proposal, head };
      const prompt = proposalGoalText('', 7, { ...guard, right: 'proposal', why: 'sim' }, policy.foreignPr);
      const publish = prompt.match(/`(git push [^`]+)`/)![1]!;
      const checkout = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement, remoteRepo: join(root, 'checkout'), repoUrl: remote } }, 7, join(root, 'absent'));
      // All runs use the actual mission checkout and hook. A repair that left the head of the pull request behind is refused; one that only
      // did not take the newest main in is compared with the main its pull request comes from, and passes (#63837).
      for (const mode of ['without-target', 'without-merge', 'shipped'] as const) {
        const work = join(root, mode); mkdirSync(work);
        const script = missionLaunchScript({ pathEnv: '', work, checkout, guard, command: `
          gh() { echo "$@" > "$w/opened"; }
          ${mode === 'without-target' ? `git checkout -q --detach ${main} || exit 8` : mode === 'without-merge' ? 'git checkout -q --detach "$repair_head" || exit 8' : ''}
          echo fixed >> target
          git add target && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 9
          ${publish} || exit 4
          touch "$w/receipt.tmp"` });
        const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
        if (mode === 'without-target') {
          assert.equal(result.status, 4, result.stderr);
          assert.match(readFileSync(join(work, 'diff-refused'), 'utf8'), /repair target is not an ancestor of the proposed head/);
          assert.equal(existsSync(join(work, 'receipt.json')), false);
        } else {
          assert.equal(result.status, 0, result.stderr);
          assert.equal(existsSync(join(work, 'receipt.json')), true);
          const pushed = execFileSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/' + proposal], { encoding: 'utf8' }).trim();
          assert.equal(spawnSync('git', ['--git-dir', remote, 'merge-base', '--is-ancestor', main, pushed]).status, mode === 'shipped' ? 0 : 1);
          assert.equal(spawnSync('git', ['--git-dir', remote, 'merge-base', '--is-ancestor', head, pushed]).status, 0);
          execFileSync('git', ['--git-dir', remote, 'update-ref', '-d', 'refs/heads/' + proposal]);
        }
        ctx.recorder.event('repair.push', { mode, status: result.status });
      }
      // Concurrent missions share the checkout store but have independent worktrees and receipts.
      const launch = (name: string, interrupted = false) => {
        const work = join(root, name); mkdirSync(work);
        const script = missionLaunchScript({ pathEnv: '', work, checkout, command: `
          git merge-base --is-ancestor ${main} HEAD || exit 11
          git merge-base --is-ancestor ${head} HEAD || exit 12
          ${interrupted ? 'exit 41' : 'touch "$w/receipt.tmp"'}` });
        return { work, child: Bun.spawn(['sh', '-c', script], { stdout: 'ignore', stderr: 'pipe' }) };
      };
      const concurrent = [launch('concurrent-one'), launch('concurrent-two')];
      const exits = await Promise.all(concurrent.map(({ child }) => child.exited));
      assert.deepEqual(exits, [0, 0]);
      for (const { work } of concurrent) assert.equal(existsSync(join(work, 'receipt.json')), true);
      const cut = launch('interrupted', true);
      assert.equal(await cut.child.exited, 41);
      assert.equal(existsSync(join(cut.work, 'receipt.json')), false);
      const retry = launch('after-interruption');
      assert.equal(await retry.child.exited, 0);
      assert.equal(existsSync(join(retry.work, 'receipt.json')), true);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
