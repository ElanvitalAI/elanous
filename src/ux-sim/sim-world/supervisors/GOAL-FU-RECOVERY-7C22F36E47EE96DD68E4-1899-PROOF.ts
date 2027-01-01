import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { simWorldScenarios as repair } from './GOAL-FLEET-PROPOSAL-WRONG-BASE-PROOF.js';

export const simWorldScenarios = [{
  ...repair[0]!,
  id: 'GOAL-FU-RECOVERY-7C22F36E47EE96DD68E4-1899-PROOF',
  async run(ctx: Parameters<typeof repair[0]['run']>[0]) {
    // The named historical commits are not part of this fixture. This is a separate,
    // reproducible analogue of the five-file refusal, not a replay of those commits.
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'repair-pin-'));
    try {
      const seed = join(root, 'seed'), remote = join(root, 'remote.git'), work = join(root, 'work');
      mkdirSync(seed); mkdirSync(work);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: seed, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      git('commit', '-qm', 'base', '--allow-empty');
      git('branch', 'owner');
      writeFileSync(join(seed, 'fresh'), 'main');
      mkdirSync(join(seed, 'scripts'));
      writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
      git('add', '.'); git('commit', '-qm', 'main');
      git('clone', '-q', '--bare', '.', remote);
      git('switch', '-q', 'owner');
      writeFileSync(join(seed, 'target'), 'owner');
      git('add', '.'); git('commit', '-qm', 'target');
      const head = git('rev-parse', 'HEAD'), proposal = 'fleet/proposal-7-' + head.slice(0, 12);
      git('push', '-q', remote, 'HEAD:refs/pull/7/head');
      const policy = loadFleetConductorPolicy();
      const guard = { pr: 7, owner: 'sim', branch: 'owner', proposal, head };
      const prompt = proposalGoalText('', 7, { ...guard, right: 'proposal', why: 'sim' }, policy.foreignPr);
      const publish = prompt.match(/`(git push [^`]+)`/)![1]!.split(' && gh')[0]!;
      const checkout = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement,
        remoteRepo: join(root, 'checkout'), repoUrl: remote } }, 7, join(root, 'absent'));
      const script = missionLaunchScript({ pathEnv: '', work, checkout, guard, command: `
        test -s "$dir/repair-base" || { echo 'expected launch repair-base pin, observed absent' >&2; exit 11; }
        pin=$(cat "$dir/repair-base")
        printf '%s\\n' "$pin" > "$w/original-pin"
        echo fixed >> target
        git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 12
        mine=$(git rev-parse HEAD)
        git checkout -q --detach origin/main || exit 13
        mkdir -p src/ux-sim/sim-world/fleet src/ux-sim/worlds/packs/fleet src/ux-sim/worlds/expect/fleet
        touch m1 m2 m3 m4
        for f in src/ux-sim/sim-world/fleet/GOAL-PROOF.ts src/ux-sim/sim-world/fleet/GOAL-PROOF.sim.test.ts src/ux-sim/worlds/packs/fleet/GOAL-PROOF.yaml src/ux-sim/worlds/expect/fleet/goal-proof.json; do echo landed > "$f"; done
        git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm landed || exit 14
        landed=$(git rev-parse HEAD)
        git checkout -q --detach "$mine" && git -c user.name=sim -c user.email=sim@example.invalid merge -q -m 'merge main' "$landed" || exit 15
        git update-ref refs/remotes/origin/main "$landed" || exit 16
        for f in src/ux-sim/sim-world/fleet/GOAL-PROOF.ts src/ux-sim/sim-world/fleet/GOAL-PROOF.sim.test.ts src/ux-sim/worlds/packs/fleet/GOAL-PROOF.yaml src/ux-sim/worlds/expect/fleet/goal-proof.json; do echo repaired >> "$f"; done
        git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm proof || exit 17
        ${publish} || exit 18
        rm "$dir/repair-base"
        if ${publish}; then echo 'expected refusal without repair-base, observed acceptance' >&2; exit 19; fi
        cp "$w/diff-refused" "$w/unpinned-refusal"
        printf '%s\\n' "$pin" > "$dir/repair-base"
        ${publish} || exit 20
        touch "$w/receipt.tmp"` });
      const run = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
      ctx.recorder.event('proposal.push', { mode: 'pin-absent', status: run.status });
      assert.equal(run.status, 0, `expected pinned acceptance and unpinned refusal; observed status ${run.status}: ${run.stderr}`);
      const refusal = readFileSync(join(work, 'unpinned-refusal'), 'utf8');
      assert.match(refusal, /Error: files 5\/60, outside target 4\/3/, `expected five-file refusal without pin; observed ${refusal}`);
      const relaunch = missionLaunchScript({ pathEnv: '', work, checkout: `cd "$w/tree" || exit 1
        repair_head=${head}
        unlink "$(git rev-parse --absolute-git-dir)/capsule-hooks/mission" || exit 1`, command: `
        actual=$(cat "$dir/repair-base")
        test "$actual" = "$(cat "$w/original-pin")" || { echo "expected preserved repair-base pin, observed $actual" >&2; exit 21; }
        ${publish} || exit 22
        touch "$w/receipt.tmp"` });
      const rerun = spawnSync('sh', ['-c', relaunch], { encoding: 'utf8' });
      ctx.recorder.event('proposal.push', { mode: 'relaunch-after-merge', status: rerun.status });
      assert.equal(rerun.status, 0, `expected preserved repair-base acceptance on relaunch; observed status ${rerun.status}: ${rerun.stderr}`);

      // The baseline above keeps the historical refusal check. This second, independent run is the missing
      // relaunch proof: it never removes or rewrites repair-base. The first launch smart-merges a newer
      // origin/main containing the four landed proof files; the second launch re-enters the same worktree
      // through missionLaunchScript and must preserve the original fork pin by itself.
      const relaunchRoot = mkdtempSync(join(root, 'relaunch-'));
      try {
        const seed2 = join(relaunchRoot, 'seed'), remote2 = join(relaunchRoot, 'remote.git'), work2 = join(relaunchRoot, 'work');
        mkdirSync(seed2); mkdirSync(work2);
        const git2 = (...args: string[]) => execFileSync('git', args, { cwd: seed2, encoding: 'utf8' }).trim();
        git2('init', '-q', '-b', 'main');
        git2('config', 'user.name', 'sim'); git2('config', 'user.email', 'sim@example.invalid');
        git2('commit', '-qm', 'base', '--allow-empty');
        git2('branch', 'owner');
        writeFileSync(join(seed2, 'fresh'), 'main');
        mkdirSync(join(seed2, 'scripts'));
        writeFileSync(join(seed2, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
        const proofFiles = [
          'src/ux-sim/sim-world/fleet/GOAL-PROOF.ts',
          'src/ux-sim/sim-world/fleet/GOAL-PROOF.sim.test.ts',
          'src/ux-sim/worlds/packs/fleet/GOAL-PROOF.yaml',
          'src/ux-sim/worlds/expect/fleet/goal-proof.json',
        ];
        git2('clone', '-q', '--bare', '.', remote2);
        git2('switch', '-q', 'owner');
        mkdirSync(join(seed2, 'src/ux-sim/sim-world/fleet'), { recursive: true });
        mkdirSync(join(seed2, 'src/ux-sim/worlds/packs/fleet'), { recursive: true });
        mkdirSync(join(seed2, 'src/ux-sim/worlds/expect/fleet'), { recursive: true });
        for (const f of proofFiles) writeFileSync(join(seed2, f), 'landed\n');
        writeFileSync(join(seed2, 'target'), 'owner');
        git2('add', '.'); git2('commit', '-qm', 'target');
        const head2 = git2('rev-parse', 'HEAD'), proposal2 = 'fleet/proposal-7-' + head2.slice(0, 12);
        git2('push', '-q', remote2, 'HEAD:refs/pull/7/head');
        // Main advances after the repair forked, but before its mission launches. These are the
        // four already-landed proof files the repair must not be charged for.
        git2('switch', '-q', 'main');
        mkdirSync(join(seed2, 'src/ux-sim/sim-world/fleet'), { recursive: true });
        mkdirSync(join(seed2, 'src/ux-sim/worlds/packs/fleet'), { recursive: true });
        mkdirSync(join(seed2, 'src/ux-sim/worlds/expect/fleet'), { recursive: true });
        for (const f of proofFiles) writeFileSync(join(seed2, f), 'landed\n');
        git2('add', '.'); git2('commit', '-qm', 'main with landed proof');
        git2('push', '-q', remote2, 'HEAD:refs/heads/main');
        const guard2 = { pr: 7, owner: 'sim', branch: 'owner', proposal: proposal2, head: head2 };
        const prompt2 = proposalGoalText('', 7, { ...guard2, right: 'proposal', why: 'sim' }, policy.foreignPr);
        const publish2 = prompt2.match(/`(git push [^`]+)`/)![1]!.split(' && gh')[0]!;
        const checkout2 = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement,
          remoteRepo: join(relaunchRoot, 'checkout'), repoUrl: remote2 } }, 7, join(relaunchRoot, 'absent'));
        const firstLaunch = missionLaunchScript({ pathEnv: '', work: work2, checkout: checkout2, guard: guard2, command: `
          test -s "$dir/repair-base" || { echo 'expected first launch repair-base pin, observed absent' >&2; exit 21; }
          pin=$(cat "$dir/repair-base")
          initial=$(git rev-parse origin/main)
          printf '%s\\n' "$initial" > "$w/original-pin"
          echo fixed >> target
          git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 22
          mine=$(git rev-parse HEAD)
          landed=$(git -c user.name=sim -c user.email=sim@example.invalid commit-tree -p origin/main -m 'newer main' origin/main^{tree}) || exit 23
          git update-ref refs/remotes/origin/main "$landed" || exit 24
          git checkout -q --detach "$mine" && git -c user.name=sim -c user.email=sim@example.invalid merge -q -m 'merge newer main' "$landed" || exit 25
          for f in ${proofFiles.join(' ')}; do echo repaired >> "$f"; done
          git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm proof || exit 27
          test "$pin" = "$(cat "$w/original-pin")" || { echo "expected original launch fork base $(cat "$w/original-pin"), observed $pin" >&2; exit 28; }
          ${publish2} || exit 29
          touch "$w/receipt.tmp"` });
        const first = spawnSync('sh', ['-c', firstLaunch], { encoding: 'utf8' });
        ctx.recorder.event('proposal.push', { mode: 'relaunch-first-smart-merge', status: first.status });
        assert.equal(first.status, 0, `expected first smart-merge push to succeed; observed ${first.status}: ${first.stderr}`);

        // This is a real second missionLaunchScript invocation against the preserved worktree. Its checkout
        // step is only the relaunch's already-existing workspace handoff; pin setup and the push hook remain production code.
        const relaunchCheckout = `repair_head=${head2}; export repair_head; cd "$w/tree" || exit 31`;
        const secondLaunch = missionLaunchScript({ pathEnv: '', work: work2, checkout: relaunchCheckout, guard: guard2, command: `
          for f in ${proofFiles.join(' ')}; do git show "origin/main:$f" >/dev/null || { echo "expected landed proof file in origin/main: $f" >&2; exit 32; }; done
          test -s "$dir/repair-base" || { echo 'expected relaunch to preserve repair-base, observed absent' >&2; exit 33; }
          expected=$(cat "$w/original-pin")
          observed=$(cat "$dir/repair-base")
          test "$observed" = "$expected" || { echo "expected preserved original fork base $expected, observed $observed" >&2; exit 34; }
          echo relaunched >> target
          git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm relaunch || exit 35
          ${publish2} || exit 36
          test "$(cat "$dir/repair-base")" = "$expected" || { echo 'repair-base changed during relaunch push' >&2; exit 37; }
          touch "$w/receipt.tmp"` });
        const second = spawnSync('sh', ['-c', secondLaunch], { encoding: 'utf8' });
        ctx.recorder.event('proposal.push', { mode: 'relaunch-preserved-pin', status: second.status });
        assert.equal(second.status, 0, `expected relaunch push with preserved pin to succeed; observed ${second.status}: ${second.stderr}`);
        assert.notEqual(git2('ls-remote', remote2, 'refs/heads/' + proposal2), '', 'expected relaunch push to update the proposal ref');
      } finally { rmSync(relaunchRoot, { recursive: true, force: true }); }
      const original = await repair[0]!.run(ctx);
      assert.deepEqual(original, { ok: true });
      return original;
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
