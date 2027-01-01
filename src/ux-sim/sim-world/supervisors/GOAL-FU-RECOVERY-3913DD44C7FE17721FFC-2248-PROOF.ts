// GOAL-FU-RECOVERY-3913DD44C7FE17721FFC-2248-PROOF — cell 3913DD44C7FE17721FFC-2248 (live: fefd594 landed 22:51, the
// re-push at 22:57 was refused with exit 1 from the repair gate's `merge-base --is-ancestor main head`).
// The repair gate reads live `refs/remotes/origin/main`, so when main advances past the base a repair was built on
// (the host fetches while the capsule works), a faithful repair is refused and the old message blamed the repair
// diff without naming the move or the remedy. The hook now recognizes the move shape — target still an ancestor of
// head (the repair landed intact) while main is not — and refuses `repair-base-moved` saying which side moved and
// prescribing the rebase.
// C1: a repair push against an unmoved main still passes (regression), and after main moves the same repair is
// refused `repair-base-moved` with the rebase remedy, the branch not moved. E1: reverting the move-aware refusal
// (mutation `if (intact) refuseBaseMoved(launch);` → sentinel) re-blames the repair diff — the same informational drop returns.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devNull } from 'node:os';
import { capsulePushSetup } from '../../../worker/capsule-pre-push.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import type { SimWorldScenario } from '../types.js';

export const MUTATION = 'if (intact) refuseBaseMoved(launch);';

export interface MovedSeen {
  hooked: boolean;
  mutated: boolean;
  cleanStatus: number | null;
  delivered: boolean;
  moved: { status: number | null; movedKind: boolean; rebase: boolean; blamesDiff: boolean; kind: string };
}

export async function movedProof(root: string, disable = false): Promise<MovedSeen> {
  const cwd = join(root, 'repair');
  const upstream = join(root, 'upstream.git');
  const destination = join(root, 'destination.git');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'base') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const push = () => {
    const result = spawnSync('git', ['push', '-q', destination, 'HEAD:refs/heads/repair'], { cwd, env, encoding: 'utf8' });
    return { status: result.status, stderr: result.stderr };
  };
  // A small external project is enough to exercise the installed repair guard through git push.
  // Its non-TypeScript changes let the hook take its normal external-project path after that guard.
  execFileSync('git', ['init', '-q', '-b', 'main', join(root, 'cache')], { env });
  execFileSync('git', ['-C', join(root, 'cache'), 'worktree', 'add', '-q', '--orphan', '-b', 'repair', cwd], { env });
  git('init', '-q', '--bare', upstream);
  git('init', '-q', '--bare', destination);
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'simkit@example.invalid');
  const commit = (file: string, body: string) => {
    writeFileSync(join(cwd, file), body);
    git('add', '-A');
    git('commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  commit('base.txt', 'base\n');
  git('push', '-q', upstream, 'HEAD:refs/heads/main');
  git('config', 'url.' + upstream + '.insteadOf', loadRemoteUniversePolicy().repoUrl);
  git('remote', 'add', 'origin', loadRemoteUniversePolicy().repoUrl);
  git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  execFileSync('sh', ['-c', capsulePushSetup()], { cwd, env });
  const hooks = join(git('config', 'core.hooksPath'));
  let mutated = false;
  if (disable) {
    const file = join(hooks, 'check.ts');
    const source = readFileSync(file, 'utf8');
    mutated = source.includes(MUTATION);
    if (!mutated) return { hooked: existsSync(join(hooks, 'check.ts')), mutated, cleanStatus: -1, delivered: false, moved: { status: -1, movedKind: false, rebase: false, blamesDiff: false, kind: 'mutation-anchor-missing' } };
    writeFileSync(file, source.replace(MUTATION, ';'));
  }
  const hooked = existsSync(join(hooks, 'check.ts'));
  const repair = commit('change.txt', 'changed\n');
  writeFileSync(join(hooks, 'repair-head'), repair);
  const clean = push();
  if (clean.status !== 0) throw new Error(`Initial repair push failed (${clean.status ?? 'unknown'}): ${clean.stderr}`);
  // The host fetches a moved main: a same-tree commit on top of the launch base that the repair branch does not carry.
  const launch = git('--git-dir', upstream, 'rev-parse', 'refs/heads/main');
  const moved = git('commit-tree', 'HEAD^{tree}', '-p', launch, '-m', 'world moved on');
  // Fetch the world-building commit into upstream without invoking the repair push.
  execFileSync('git', ['--git-dir', upstream, 'fetch', '-q', cwd, moved], { env });
  execFileSync('git', ['--git-dir', upstream, 'update-ref', 'refs/heads/main', moved], { env });
  git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  const refused = push();
  const ledger = existsSync(join(hooks, 'events.jsonl'))
    ? readFileSync(join(hooks, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line).kind)
    : [];
  return {
    hooked, mutated, cleanStatus: clean.status,
    delivered: git('--git-dir', destination, 'rev-parse', 'refs/heads/repair') === repair,
    moved: {
      status: refused.status, movedKind: refused.stderr.includes('repair-base-moved'), rebase: refused.stderr.includes('rebase'),
      blamesDiff: refused.stderr.includes('Repair diff refused'), kind: String(ledger.at(-1) ?? ''),
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-3913DD44C7FE17721FFC-2248-PROOF',
  title: 'Repair gate names a moved main with a rebase remedy instead of blaming a faithful repair diff',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'main-move-'));
    try {
      const seen = await movedProof(dir, false);
      ctx.recorder.event('fu-recovery-2248.moved', { ...seen });
      const good = seen.hooked && !seen.mutated && seen.cleanStatus === 0 && seen.delivered
        && seen.moved.status === 1 && seen.moved.movedKind && seen.moved.rebase && !seen.moved.blamesDiff
        && seen.moved.kind === 'repair-base-moved';
      if (!good) return { ok: false, reason: 'C1 moved-main repair not named with a rebase remedy', diff: JSON.stringify(seen) };
      const off = await movedProof(mkdtempSync(join(dir, 'off-')), true);
      ctx.recorder.event('fu-recovery-2248.e1', { ...off });
      const e1ok = off.hooked && off.mutated && off.cleanStatus === 0 && off.delivered
        && off.moved.status === 1 && off.moved.blamesDiff && !off.moved.rebase && off.moved.kind === 'repair-diff-refused';
      if (!e1ok) return { ok: false, reason: 'E1 reverting the move-aware refusal re-blames the repair diff', diff: JSON.stringify(off) };
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
