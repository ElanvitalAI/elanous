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
      for (const mode of ['stale', 'outside', 'cap', 'normal']) {
        const work = join(root, mode);
        mkdirSync(work);
        const script = missionLaunchScript({ pathEnv: '', work, checkout, guard, command: `
          test -f fresh && test -f target || exit 2
          gh() { echo "$@" > "$w/opened"; }
          ${mode === 'stale' ? 'git checkout -q --detach "$repair_head"' : ''}
          ${mode === 'outside' ? 'touch a b c d' : mode === 'cap' ? 'touch $(seq 1 61)' : 'echo fixed >> target'}
          git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 3
          ${publish} || exit 4
          touch "$w/receipt.tmp"` });
        const run = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
        ctx.recorder.event('proposal.push', { mode, status: run.status });
        assert.equal(run.status, mode === 'normal' ? 0 : 4, run.stderr);
        assert.equal(existsSync(join(work, 'opened')), mode === 'normal');
        assert.equal(git('ls-remote', remote, 'refs/heads/' + proposal) !== '', mode === 'normal');
      }
      assert(readFileSync(join(root, 'cap/diff-refused'), 'utf8').includes('files 62/60'));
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
        prView: () => ({ ...pr, head, branch: proposal }),
        readMission: () => ({ status: 'failed', summary: 'repair-diff-refused ' + readFileSync(join(root, 'outside/diff-refused'), 'utf8') }),
      };
      nodeHarvest({ dir, policy, runId: 'sim', now: new Date(), ports: ports as ConductorPorts });
      assert(failures(root)[0]?.line.includes('outside target 4/3'));
      assert.deepEqual(alerts, [8, 9]); assert.deepEqual(closed, [8]);
      const goal = { files: ['target'] };
      assert.equal(fileBlocker([pr], new Map())(goal), undefined);
      assert.equal(fileBlocker([{ ...pr, isDraft: false }], new Map())(goal), 'target · open PR #8');
      assert.equal(fileBlocker([pr], new Map([['target', 'busy']]))(goal), 'target · batch busy');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
