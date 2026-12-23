import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { capsulePregateAfterDone } from '../../../worker/capsule-pregate.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50832-3', title: 'Gate the checkout and head belonging to the child PR',
  async run(ctx) {
    for (const identity of ['matching', 'stale', 'unreadable'] as const) {
    const repo = join(ctx.universeRoot, `repo-${ctx.seed}-${identity}`);
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh', runtimes: { sh: ['sh', '-c',
        'a="$PWD.worktrees/a"; b="$PWD.worktrees/b"; git worktree add -q -b unrelated "$a" HEAD; git -C "$a" -c user.name=sim -c user.email=sim@invalid commit -q --allow-empty -m unrelated; git worktree add -q -b target "$b" HEAD; git -C "$b" -c user.name=sim -c user.email=sim@invalid commit -q --allow-empty -m target; echo "CHILD_HARNESS_END done https://example.invalid/pull/71 sha 0123456789abcdef receipt artifacts/receipt.json"'] },
      cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/salvage',
    };
    const gated: Array<{ checkout: string; head: string }> = [];
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true,
      prHead: () => identity === 'unreadable' ? null : ({ branch: 'target', head: identity === 'stale' ? 'f'.repeat(40) : git(repo, 'rev-parse', 'target'), state: 'OPEN', crossRepository: false }) }, {
      salvagePushPolicy: null, rulesGatePolicy: null, shipToHqPolicy: null,
      afterDone: (checkout, head) => capsulePregateAfterDone(checkout, head, {
        policy: { enabled: true, hostEnv: [], skipOnHq: false, args: ['--light'], timeoutMin: 1, readyStatuses: ['GREEN'] },
        env: {}, hostname: 'sim', hqHost: null, prForHead: async () => 71,
        ports: {
          isGitCheckout: cwd => git(cwd, 'rev-parse', '--is-inside-work-tree') === 'true',
          run: async (_argv, cwd) => { gated.push({ checkout: cwd, head: git(cwd, 'rev-parse', 'HEAD') }); return { code: 0, stdout: '{"status":"GREEN"}' }; },
          ready: async () => true,
        },
      }),
    });
    const events: unknown[] = [];
    const spawned = await driver.spawn({ owner: 'sim', goal: 'CHILD_HARNESS_END done https://example.invalid/pull/71 sha 0123456789abcdef receipt artifacts/receipt.json', params: { repo } }, policy, event => events.push(event));
    await driver.cleanup!(spawned.ref, policy);
    const expected = git(repo, 'rev-parse', 'target');
    ctx.recorder.event('capsule.pr-head', { identity, expected, gated, end: driver.end(spawned.ref), events });
    if (identity === 'matching' ? gated.length !== 1 || basename(gated[0]!.checkout) !== 'b' || gated[0]!.head !== expected : gated.length !== 0) return simWorldFailure('wrong-pr-checkout', JSON.stringify({ identity, expected, gated }));
    }
    return { ok: true };
  },
}];
