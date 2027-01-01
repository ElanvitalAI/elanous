import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { loadFleetConductorPolicy, missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-FA96047BC512D04E538A-18936-PROOF',
  title: 'A stale repair receives its pinned base and can be repaired',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-pin-'));
    try {
      const seed = join(root, 'seed'), remote = join(root, 'remote.git'), work = join(root, 'work');
      mkdirSync(seed); mkdirSync(work);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: seed, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      git('commit', '-qm', 'base', '--allow-empty'); git('branch', 'owner');
      writeFileSync(join(seed, 'fresh'), 'main'); mkdirSync(join(seed, 'scripts'));
      writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
      git('add', '.'); git('commit', '-qm', 'advance main');
      const pinned = git('rev-parse', 'HEAD');
      git('clone', '-q', '--bare', '.', remote); git('switch', '-q', 'owner');
      writeFileSync(join(seed, 'target'), 'owner'); git('add', '.'); git('commit', '-qm', 'owner');
      const head = git('rev-parse', 'HEAD'), proposal = 'fleet/proposal-7-' + head.slice(0, 12);
      git('push', '-q', remote, 'HEAD:refs/pull/7/head');
      const policy = loadFleetConductorPolicy();
      const guard = { pr: 7, owner: 'sim', branch: 'owner', proposal, head };
      const prompt = proposalGoalText('', 7, { ...guard, right: 'proposal', why: 'sim' }, policy.foreignPr);
      const publish = prompt.match(/`(git push [^`]+)`/)![1]!.split(' && gh')[0]!;
      const checkout = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement, remoteRepo: join(root, 'checkout'), repoUrl: remote } }, 7, join(root, 'absent'));
      const script = missionLaunchScript({ pathEnv: '', work, checkout, guard, command: `
        test -f fresh && test -f target || exit 11
        git checkout -q --detach ${pinned} || exit 12
        echo fixed >> target
        git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 13
        ${publish} && exit 14
        cp "$w/diff-refused" "$w/stale-refusal" || exit 15
        git checkout -q --detach "$repair_head" && echo fixed >> target || exit 12
        git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 13
        git -c user.name=sim -c user.email=sim@example.invalid merge -q --no-edit ${pinned} || exit 16
        ${publish} || exit 17
        test -f fresh && grep -q fixed target || exit 18
        touch "$w/receipt.tmp"
      ` });
      const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
      if (result.status !== 0) return { ok: false, reason: 'repair did not recover', diff: `status ${result.status}: ${result.stderr}` };
      const refusal = readFileSync(join(work, 'stale-refusal'), 'utf8');
      if (!refusal.includes('repair target is not an ancestor of the proposed head')) return { ok: false, reason: 'stale refusal missing', diff: refusal };
      if (!refusal.includes(`pinned base ${pinned}`) || !refusal.includes('merge that base into the repair before retrying')) return { ok: false, reason: 'pinned base recovery instructions missing', diff: refusal };
      if (!git('ls-remote', remote, 'refs/heads/' + proposal) || existsSync(join(work, 'diff-refused'))) return { ok: false, reason: 'repaired push missing or stale refusal retained', diff: result.stderr };
      ctx.recorder.event('repair-base-recovered', { staleRefused: true, recoveredPush: true });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
