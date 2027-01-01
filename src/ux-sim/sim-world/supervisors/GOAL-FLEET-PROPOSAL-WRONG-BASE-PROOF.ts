import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileBlocker } from '../../../worker/fleet-file-lanes.js';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { loadFleetConductorPolicy, missionLaunchScript, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { nodePrBook } from '../../../kit/fleet-conductor/pr-book.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-PROPOSAL-WRONG-BASE-PROOF', title: 'Fleet repair diffs and draft lanes',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'proposal-base-'));
    try {
      const policy = loadFleetConductorPolicy();
      const remote = join(root, 'remote.git'), seed = join(root, 'seed');
      const git = (...args: string[]) => execFileSync('git', args, { cwd: seed, encoding: 'utf8' }).trim();
      mkdirSync(seed);
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      git('commit', '-qm', 'base', '--allow-empty');
      git('branch', 'owner');
      writeFileSync(join(seed, 'fresh'), 'main');
      // The hook runs the checkout's type check when a commit adds TypeScript. Here it has nothing to say.
      mkdirSync(join(seed, 'scripts')); writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
      git('add', '.'); git('commit', '-qm', 'advance main');
      git('clone', '-q', '--bare', '.', remote);
      git('switch', '-q', 'owner');
      writeFileSync(join(seed, 'target'), 'owner');
      git('add', '.'); git('commit', '-qm', 'owner');
      const head = git('rev-parse', 'HEAD'), proposal = 'fleet/proposal-7-' + head.slice(0, 12);
      git('push', '-q', remote, 'HEAD:refs/pull/7/head');
      const guard = { pr: 7, owner: 'sim', branch: 'owner', proposal, head };
      const prompt = proposalGoalText('', 7, { ...guard, right: 'proposal', why: 'sim' }, policy.foreignPr);
      const publish = prompt.match(/`(git push [^`]+)`/)![1]!;
      const checkout = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement,
        remoteRepo: join(root, 'checkout'), repoUrl: remote } }, 7, join(root, 'absent'));
      // `scene`: the fix plus the one proof scene its task asks for, always four new files. `scenes`: a second scene is outside work.
      // `moved`: another PR lands on main, and a neighbour fetches it, while the body works. That excuses no
      // file outside the PR (`moved-outside`).
      // `merged`: the body takes in a main with four more files, and then main goes on again. Those four are main's; `merged-outside` still counts its own.
      // `named`: the one scene, plus four files that only borrow its name. A name is not a place, so they are outside work too.
      const scene = (id: string) => `mkdir -p src/ux-sim/sim-world/fleet src/ux-sim/worlds/packs/fleet src/ux-sim/worlds/expect/fleet
          touch src/ux-sim/sim-world/fleet/${id}.ts src/ux-sim/sim-world/fleet/${id}.sim.test.ts
          touch src/ux-sim/worlds/packs/fleet/${id}.yaml src/ux-sim/worlds/expect/fleet/${id.toLowerCase()}.json`;
      // `stale`: the body went back to the PR's own head, without the newer main. Its files are counted from where the PR left main (#63826),
      // and files the PR never named are refused there as anywhere (`stale-outside`).
      for (const mode of ['stale-outside', 'outside', 'cap', 'scenes', 'named', 'moved-outside', 'merged-outside', 'scene', 'moved', 'merged', 'normal', 'stale']) {
        const accepted = ['scene', 'moved', 'merged', 'normal', 'stale'].includes(mode);
        if (['moved', 'merged', 'normal', 'stale'].includes(mode)) git('push', '-q', remote, ':refs/heads/' + proposal);
        const work = join(root, mode);
        mkdirSync(work);
        const script = missionLaunchScript({ pathEnv: '', work, checkout, guard, command: `
          test -f fresh && test -f target || exit 2
          gh() { echo "$@" > "$w/opened"; }
          ${mode.startsWith('stale') ? 'git checkout -q --detach "$repair_head"' : ''}
          ${mode.endsWith('outside') ? 'touch a b c d' : mode === 'cap' ? 'touch $(seq 1 61)' : 'echo fixed >> target'}
          ${['scene', 'scenes', 'named'].includes(mode) ? scene('GOAL-LAND-REPAIR-7-PROOF') : ''}
          ${mode === 'scenes' ? scene('ANOTHER-SCENE') : ''}
          ${mode === 'named' ? `mkdir -p src/ux-sim/sim-world/ops
            touch src/ux-sim/GOAL-LAND-REPAIR-7-PROOF.ts src/ux-sim/GOAL-LAND-REPAIR-7-PROOF.json
            touch src/ux-sim/sim-world/ops/GOAL-LAND-REPAIR-7-PROOF.ts src/ux-sim/sim-world/fleet/GOAL-LAND-REPAIR-7-PROOF.test.ts` : ''}
          git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 3
          ${mode.startsWith('merged') ? `mine=$(git rev-parse HEAD); git checkout -q --detach origin/main; touch m1 m2 m3 m4; git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm landed; landed=$(git rev-parse HEAD)
            git checkout -q --detach "$mine" && git -c user.name=sim -c user.email=sim@example.invalid merge -q -m 'merge main' "$landed" && git update-ref refs/remotes/origin/main "$landed" || exit 3` : ''}
          ${/^m(?:ov|erg)ed/.test(mode) ? 'git update-ref refs/remotes/origin/main "$(git -c user.name=sim -c user.email=sim@example.invalid commit-tree -p origin/main -m landed origin/main^{tree})"' : ''}
          ${publish} || exit 4
          touch "$w/receipt.tmp"` });
        const run = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
        ctx.recorder.event('proposal.push', { mode, status: run.status });
        assert.equal(run.status, accepted ? 0 : 4, run.stderr);
        assert.equal(existsSync(join(work, 'opened')), accepted);
        assert.equal(git('ls-remote', remote, 'refs/heads/' + proposal) !== '', accepted);
      }
      // FU-RECOVERY-7C22F36E47EE96DD68E4-1899: a smart-merge of a newer main into the repair head rewrites the pin.
      // The next push then counts every file that landed on main as the repair (files 5/60, outside target 4/3).
      {
        git('push', '-q', remote, ':refs/heads/' + proposal);
        const work = join(root, 'smart-merge');
        mkdirSync(work);
        const script = missionLaunchScript({ pathEnv: '', work, checkout, guard, command: `
          test -f fresh && test -f target || exit 2
          echo fixed >> target
          git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 3
          pin=$(cat "$dir/repair-base")
          git -C "$w/tree" update-ref refs/remotes/origin/main "$(git -C "$w/tree" -c user.name=sim -c user.email=sim@example.invalid commit-tree -p origin/main -m landed origin/main^{tree})"
          # The stub gh records its first call and then falls through to the real client, so stop after the push.
          ${publish.split(' && gh')[0]} || exit 4
          test "$(cat "$dir/repair-base")" = "$pin" || exit 5
          touch "$w/receipt.tmp"` });
        const merged = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
        ctx.recorder.event('proposal.push', { mode: 'smart-merge', status: merged.status });
        assert.equal(merged.status, 0, merged.stderr);
        assert.equal(git('ls-remote', remote, 'refs/heads/' + proposal) !== '', true);
      }
      assert(readFileSync(join(root, 'cap/diff-refused'), 'utf8').includes('files 62/60'));
      assert(readFileSync(join(root, 'scenes/diff-refused'), 'utf8').includes('outside target 4/3'));
      assert(readFileSync(join(root, 'moved-outside/diff-refused'), 'utf8').includes('outside target 4/3'));
      assert(readFileSync(join(root, 'named/diff-refused'), 'utf8').includes('outside target 4/3'));
      assert(readFileSync(join(root, 'stale-outside/diff-refused'), 'utf8').includes('outside target 4/3: a, b, c, d'));
      assert(readFileSync(join(root, 'merged-outside/diff-refused'), 'utf8').includes('outside target 4/3: a, b, c, d'));
      // The refusal must name the outside files, or the repair body guesses (FAIL-STRUCT-848375CF862547E30756-1920).
      assert(readFileSync(join(root, 'outside/diff-refused'), 'utf8').includes('outside target 4/3: a, b, c, d'));
      assert(readFileSync(join(root, 'named/diff-refused'), 'utf8').includes('sim-world/ops/GOAL-LAND-REPAIR-7-PROOF.ts'));
      assert(readFileSync(join(root, 'normal/opened'), 'utf8').includes('pr create --draft --base main'));
      const dir = join(root, 'agents', 'fleet'), id = 'LAND-REPAIR-7';
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, batch: 'b', status: 'placed', attempts: 0 } },
        batches: { b: { id: 'b', goals: [id], executionPath: 'mission', state: 'placed', host: 'sim' } } }));
      const alerts: number[] = [], closed: number[] = [];
      const pr = { state: 'OPEN', title: 'fleet proposal for #7', headRefName: proposal, headRefOid: head,
        number: 8, isCrossRepository: false, changedFiles: 9419, isDraft: true, files: [{ path: 'target' }] };
      const ports: Partial<ConductorPorts> = {
        hosts: () => ['sim'], proposalSnapshot: () => [pr, { ...pr, number: 9, title: 'Manual change' }],
        alertOversize: n => !!alerts.push(n), closeProposal: n => !!closed.push(n),
        prView: () => ({ ...pr, head, branch: proposal, base: policy.ship.base ?? 'main' }),
        // source: #65960 — a proposal is closed only when its measured diff exceeds the 60-file cap.
        // source: graphs/policies/fleet-conductor.yaml#foreign_pr.file_cap
        repairFacts: (_target) => {
          const fileCount = Math.max(61, policy.foreignPr.fileCap + 1);
          return { files: Array.from({ length: fileCount }, (_, i) => `changed-${i}`), conflict: false };
        },
        readMission: () => ({ status: 'failed', summary: 'repair-diff-refused ' + readFileSync(join(root, 'outside/diff-refused'), 'utf8') }),
      };
      nodeHarvest({ dir, policy, runId: 'sim', now: new Date(), ports: ports as ConductorPorts });
      const refusalLine = failures(root)[0]?.line ?? '';
      assert(refusalLine.includes('outside target 4/3'));
      assert(refusalLine.includes(': a, b, c, d'), 'repair refusal names the outside paths');
      await nodePrBook({ dir, policy, runId: 'sim', now: new Date(), ports: ports as ConductorPorts });
      assert.deepEqual(alerts, [8, 9]); assert.deepEqual(closed, [8]);
      const goal = { files: ['target'] };
      assert.equal(fileBlocker([pr], new Map())(goal), undefined);
      assert.equal(fileBlocker([{ ...pr, isDraft: false }], new Map())(goal), 'target · open PR #8');
      assert.equal(fileBlocker([pr], new Map([['target', 'busy']]))(goal), 'target · batch busy');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
