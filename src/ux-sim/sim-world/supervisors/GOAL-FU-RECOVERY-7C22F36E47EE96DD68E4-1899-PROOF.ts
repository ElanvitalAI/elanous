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
        echo fixed >> target
        git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 12
        mine=$(git rev-parse HEAD)
        git checkout -q --detach origin/main || exit 13
        mkdir -p src/ux-sim/sim-world/fleet src/ux-sim/worlds/packs/fleet src/ux-sim/worlds/expect/fleet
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
      const original = await repair[0]!.run(ctx);
      assert.deepEqual(original, { ok: true });
      return original;
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
