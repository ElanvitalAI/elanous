// Regression proof for the existing-PR half of POST-LAND-CORE-50832.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', [
  '-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@invalid', '-c', 'commit.gpgsign=false', ...args,
], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50832-PROOF',
  title: 'Existing PR pregate selects its matching nested checkout',
  async run(ctx) {
    const repo = join(ctx.universeRoot, `repo-${ctx.seed}`);
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh',
      runtimes: { sh: ['sh', '-c', 'a="$PWD.worktrees/self-impl-a"; b="$PWD.worktrees/self-impl-b"; git worktree add -q -b unrelated "$a" HEAD && git -C "$a" -c user.name=sim -c user.email=sim@invalid -c commit.gpgsign=false commit -q --allow-empty -m unrelated && echo dirty > "$a/unrelated.txt" && git worktree add -q -b pr-branch "$b" HEAD && git -C "$b" -c user.name=sim -c user.email=sim@invalid -c commit.gpgsign=false commit -q --allow-empty -m pr && echo {goal}'] },
      cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const gated: Array<{ checkout: string; head: string; branch: string }> = [];
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true,
      prHead: () => ({ branch: 'pr-branch', head: git(repo, 'rev-parse', 'pr-branch'), state: 'OPEN', crossRepository: false }),
    }, { salvagePushPolicy: null, afterDone: async (checkout, head) => {
      gated.push({ checkout, head, branch: git(checkout, 'rev-parse', '--abbrev-ref', 'HEAD') });
      return { state: 'skipped', line: 'synthetic pregate observed' };
    } });
    const spawned = await driver.spawn({ owner: 'sim', params: { repo },
      goal: 'CHILD_HARNESS_END done nested https://github.com/o/r/pull/50401 sha 0123456789abcdef receipt artifacts/receipt.json' }, policy, () => {});
    await driver.cleanup!(spawned.ref, policy);
    const ok = gated.length === 1 && gated[0]!.checkout.endsWith('self-impl-b') && gated[0]!.branch === 'pr-branch'
      && gated[0]!.head === git(repo, 'rev-parse', 'pr-branch') && gated[0]!.head !== git(repo, 'rev-parse', 'unrelated');
    ctx.recorder.event('existing-pr-pregate', { gated, ok });
    ctx.recorder.event('simkit.metric', { tasks: 1, completed: ok ? 1 : 0 });
    if (!ok) return simWorldFailure('wrong-existing-pr-checkout', JSON.stringify(gated));
    return { ok: true };
  },
}];
