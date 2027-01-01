import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { loadFleetConductorPolicy, missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-51121-PROOF',
  title: 'Repair pin survives a real main merge and second push',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'repair-pin-'));
    try {
      const seed = join(root, 'seed'), remote = join(root, 'remote.git'), work = join(root, 'work');
      mkdirSync(seed); mkdirSync(work);
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git(seed, 'init', '-q', '-b', 'main');
      git(seed, 'config', 'user.name', 'sim'); git(seed, 'config', 'user.email', 'sim@example.invalid');
      git(seed, 'commit', '-qm', 'base', '--allow-empty');
      git(seed, 'branch', 'owner');
      writeFileSync(join(seed, 'main-file'), 'main');
      git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'main');
      git(seed, 'clone', '-q', '--bare', '.', remote);
      git(seed, 'switch', '-q', 'owner');
      writeFileSync(join(seed, 'target'), 'owner');
      git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'owner');
      const head = git(seed, 'rev-parse', 'HEAD'), proposal = 'fleet/proposal-7-' + head.slice(0, 12);
      git(seed, 'push', '-q', remote, 'HEAD:refs/pull/7/head');
      const policy = loadFleetConductorPolicy();
      const guard = { pr: 7, owner: 'sim', branch: 'owner', proposal, head };
      const prompt = proposalGoalText('', 7, { ...guard, right: 'proposal', why: 'sim' }, policy.foreignPr);
      const push = prompt.match(/`(git push [^`]+)`/)![1]!.split(' && gh')[0]!;
      const checkout = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement,
        remoteRepo: join(root, 'checkout'), repoUrl: remote } }, 7, join(root, 'absent'));
      const first = missionLaunchScript({ pathEnv: '', work, checkout, guard, command: `
        echo fixed >> target
        git add target && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 3
        cat "$dir/repair-base" > "$w/original-pin" || exit 4
        ${push} || exit 5
        touch "$w/receipt.tmp"` });
      const run = (script: string) => spawnSync('sh', ['-c', script], { encoding: 'utf8' });
      const initial = run(first);
      assert.equal(initial.status, 0, initial.stderr);
      const tree = join(work, 'tree');
      const firstHead = git(tree, 'rev-parse', 'HEAD');
      assert.equal(git(seed, 'ls-remote', remote, 'refs/heads/' + proposal).split(/\s+/)[0], firstHead);
      const pin = readFileSync(join(work, 'original-pin'), 'utf8').trim();
      assert.match(pin, /^[a-f0-9]{40}$/);
      git(seed, 'switch', '-q', 'main');
      for (const name of ['outside-a', 'outside-b', 'outside-c', 'outside-d']) writeFileSync(join(seed, name), name);
      git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'four files on main');
      git(seed, 'push', '-q', remote, 'main:main');
      git(tree, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
      git(tree, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'merge', '-q', '--no-edit', 'refs/remotes/origin/main');
      const mergedHead = git(tree, 'rev-parse', 'HEAD');
      assert.notEqual(mergedHead, firstHead);
      assert.equal(git(tree, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3);
      assert.equal(git(tree, 'diff', '--name-only', firstHead, 'HEAD').split('\n').length, 4);
      // Re-enter the live launch on the same remote worktree after its first mission ended.
      const second = missionLaunchScript({ pathEnv: '', work, checkout: `cd "$w/tree" || exit 1
        repair_head=${head}
        unlink "$(git rev-parse --absolute-git-dir)/capsule-hooks/mission" || exit 1`, command: `
        test "$(cat "$dir/repair-base")" = "$(cat "$w/original-pin")" || exit 6
        ${push} || exit 7
        touch "$w/receipt.tmp"` });
      const again = run(second);
      ctx.recorder.event('repair-pin.second-push', { status: again.status, stderr: again.stderr });
      assert.equal(again.status, 0, again.stderr);
      assert.equal(git(seed, 'ls-remote', remote, 'refs/heads/' + proposal).split(/\s+/)[0], mergedHead);
      const meta = git(tree, 'rev-parse', '--absolute-git-dir');
      assert.equal(readFileSync(join(meta, 'capsule-hooks/repair-base'), 'utf8').trim(), pin);
      // If tracking main cannot be read, the guard must fall back to the original pin, not an empty diff.
      git(tree, 'update-ref', '-d', 'refs/remotes/origin/main');
      writeFileSync(join(tree, 'target'), 'another repair\n');
      git(tree, 'add', 'target');
      git(tree, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'another repair');
      const unknown = spawnSync('sh', ['-c', push], { cwd: tree, encoding: 'utf8' });
      assert.notEqual(unknown.status, 0, 'a missing main ref must not become an empty diff');
      assert.match(unknown.stderr, /outside target 4\/3: outside-a, outside-b, outside-c, outside-d/);
      assert.doesNotMatch(unknown.stderr, /outside target 4\/3: main-file/);
      const retry = spawnSync('sh', ['-c', push], { cwd: tree, encoding: 'utf8' });
      assert.notEqual(retry.status, 0, 'the same refusal must survive a retry');
      assert.match(retry.stderr, /outside target 4\/3: outside-a, outside-b, outside-c, outside-d/);
      // A repair that also changes main-file has five outside-target files (#67155).
      writeFileSync(join(tree, 'main-file'), 'changed by repair');
      git(tree, 'add', 'main-file');
      git(tree, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'change main file');
      {
        const unknown = spawnSync('sh', ['-c', push], { cwd: tree, encoding: 'utf8' });
        assert.notEqual(unknown.status, 0, 'five outside-target files must be refused');
        // The repair also changed main-file, which is outside the target (#63826).
        assert.match(unknown.stderr, /outside target 5\/3: main-file, outside-a, outside-b, outside-c, outside-d/);
      }
      assert.equal(readFileSync(join(meta, 'capsule-hooks/repair-base'), 'utf8').trim(), pin);
      assert.equal(git(seed, 'ls-remote', remote, 'refs/heads/' + proposal).split(/\s+/)[0], mergedHead);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
