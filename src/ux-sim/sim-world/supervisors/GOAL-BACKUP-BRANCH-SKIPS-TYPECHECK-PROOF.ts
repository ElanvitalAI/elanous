import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush, pushCheckPassed, pushFeedback } from '../../../worker/capsule-pre-push.js';
import { loadRepairTargetPolicy } from '../../../worker/capsule-repair-target.js';
import { workerFleetPolicyPath } from '../../../worker/fleet-policy.js';
import type { SimWorldScenario } from '../types.js';

/** 12-23 08:20: the clean-up on a worker saved unfinished folders to `wt-backup/` branches. Each push started a type check, ran out of its
 * 240 s and left the check behind, so the folders stayed and the host stood at 385 % load. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BACKUP-BRANCH-SKIPS-TYPECHECK-PROOF',
  title: 'A backup branch is pushed without the type check, and every other branch still meets it',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'backup-push-')), cwd = join(root, 'work'), remote = join(root, 'remote.git'), trace = join(root, 'trace');
    const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'file', TRACE: trace };
    mkdirSync(join(cwd, 'scripts'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main'); git('init', '-q', '--bare', remote);
    git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    // Unfinished work: this checker refuses it whenever it is asked.
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(process.env.TRACE!, 'asked\\n'); console.error('error TS2322: unfinished'); process.exit(1);`);
    git('add', '-A'); git('commit', '-qm', 'main');
    git('remote', 'add', loadRepairTargetPolicy(workerFleetPolicyPath()).remote, remote);
    git('push', '-q', remote, 'HEAD:refs/heads/main');
    git('fetch', '-q', loadRepairTargetPolicy(workerFleetPolicyPath()).remote);
    const dir = installCapsulePush(cwd)!;
    writeFileSync(join(cwd, 'half.ts'), 'const x: number = "half";');
    git('add', '-A'); git('commit', '-qm', 'half');
    const head = git('rev-parse', 'HEAD'), sha = head.slice(0, 8), asked = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').length : 0;
    const push = (...branches: string[]) => {
      const before = asked();
      const { status } = spawnSync('git', ['push', '-q', remote, ...branches.map(b => 'HEAD:refs/heads/' + b)], { cwd, env, encoding: 'utf8' });
      return { status, asked: asked() - before };
    };
    const got = {
      refused: push('fleet/half'),                                          // an ordinary branch is checked and leaves a refusal open
      backup: push(`wt-backup/worker-1/CELL-A.b_2-${sha}`),
      // edges: names that only look like a backup, and a backup name that travels with an ordinary one
      wrongCommit: push('wt-backup/worker-1/CELL-A-01234567'), noHost: push(`wt-backup/CELL-A-${sha}`), deeper: push(`wt-backup/worker-1/x/CELL-A-${sha}`),
      prefixed: push(`fix/wt-backup/worker-1/CELL-A-${sha}`), both: push(`wt-backup/worker-1/CELL-B-${sha}`, 'fleet/half'),
    };
    const kept = { passed: pushCheckPassed(dir, head), refusalOpen: !!pushFeedback(dir), branches: git('--git-dir', remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').length };
    ctx.recorder.event('capsule.backup-push', { ...got, ...kept });
    const no = { status: 1, asked: 1 }, want = { refused: no, backup: { status: 0, asked: 0 }, wrongCommit: no, noHost: no, deeper: no, prefixed: no, both: no };
    return JSON.stringify(got) === JSON.stringify(want) && !kept.passed && kept.refusalOpen && kept.branches === 2 ? { ok: true }
      : { ok: false, reason: 'a backup push and an ordinary push are not told apart', diff: JSON.stringify({ got, want, kept }) };
  },
}];
