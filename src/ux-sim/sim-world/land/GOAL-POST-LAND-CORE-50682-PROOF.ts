// Exercise the real hand-worktree reaper against disposable local Git repositories.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50682-PROOF',
  title: 'Hand cleanup preserves unreadable and unpublished work',
  async run(ctx) {
    const base = join(ctx.universeRoot, `hand-gc-${ctx.engine}-${ctx.seed}`);
    const root = join(base, 'hands');
    const work = join(root, 'MK', 'work');
    const origin = join(base, 'origin.git');
    mkdirSync(work, { recursive: true });
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env }).toString().trim();
    const identity = (cwd: string) => { git(cwd, 'config', 'user.name', 'Sim'); git(cwd, 'config', 'user.email', 'sim@example.invalid'); };
    git(base, 'init', '--bare', '--initial-branch=main', origin);
    const seed = join(base, 'seed');
    git(base, 'clone', origin, seed);
    identity(seed);
    writeFileSync(join(seed, 'file'), 'saved\n');
    git(seed, 'add', 'file');
    git(seed, 'commit', '-m', 'saved');
    git(seed, 'push', 'origin', 'HEAD:main');
    const site = join(work, 'elanous-site');
    const tagged = join(work, 'tag-only');
    const stale = join(work, 'stale-tracking');
    const saved = join(work, 'saved-copy');
    const orphan = join(work, 'orphan');
    for (const path of [site, tagged, stale, saved]) git(base, 'clone', origin, path);

    // This commit is referenced by a local tag only, not HEAD, a branch, or origin.
    identity(tagged);
    writeFileSync(join(tagged, 'file'), 'tag only\n');
    git(tagged, 'commit', '-am', 'unpublished tag');
    const tagSha = git(tagged, 'rev-parse', 'HEAD');
    git(tagged, 'tag', 'local-only', tagSha);
    git(tagged, 'reset', '--hard', 'origin/main');

    // This local branch used to be pushed; its stale tracking ref is not evidence
    // that origin still has the commit after its remote branch is deleted.
    identity(stale);
    git(stale, 'checkout', '-b', 'vanished');
    writeFileSync(join(stale, 'file'), 'stale tracking\n');
    git(stale, 'commit', '-am', 'unpublished after remote deletion');
    const staleSha = git(stale, 'rev-parse', 'HEAD');
    git(stale, 'push', '-u', 'origin', 'vanished');
    git(seed, 'push', 'origin', ':vanished');

    // A broken linked-worktree gitdir simulates an old orphan with no Git answer.
    mkdirSync(orphan);
    writeFileSync(join(orphan, '.git'), `gitdir: ${join(base, 'missing-gitdir')}\n`);
    writeFileSync(join(orphan, 'work.txt'), 'unreadable work must survive\n');
    const orphanStatus = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain'], { cwd: orphan, env, stdio: 'pipe' }).status;
    const preconditions = {
      orphanGitFailed: orphanStatus !== 0,
      tagOnly: git(tagged, 'rev-parse', 'refs/tags/local-only') === tagSha && git(tagged, 'branch', '--contains', tagSha) === '' && git(tagged, 'rev-parse', 'HEAD') !== tagSha,
      staleTracking: git(stale, 'rev-parse', 'refs/remotes/origin/vanished') === staleSha && git(stale, 'ls-remote', 'origin', 'refs/heads/vanished') === '',
      remoteHasNeither: !git(seed, 'ls-remote', 'origin').split('\n').some(row => row.startsWith(`${tagSha}\t`) || row.startsWith(`${staleSha}\t`)),
    };
    if (Object.values(preconditions).some(value => !value)) return { ok: false, reason: 'Git fixture precondition failed', diff: JSON.stringify(preconditions) };

    // Future clock ages the disposable trees without modifying files or host clock.
    const now = new Date(Date.now() + 10 * 86400_000);
    const deps = { ...liveHandWtAgeDeps, now: () => now, freeMb: () => 100_000, busyPaths: () => [] };
    const receipt = runHandWtAge({ root, apply: true, policy: loadHandWtAgePolicy() }, deps);
    const observed = { preconditions, receipt, site: existsSync(site), tagged: existsSync(tagged), stale: existsSync(stale), orphan: existsSync(orphan), saved: existsSync(saved) };
    ctx.recorder.event('hand-gc-only-copy', observed);
    if (!observed.site || !observed.tagged || !observed.stale || !observed.orphan || observed.saved || !receipt.removed.includes(saved) || receipt.removed.some(p => [site, tagged, stale, orphan].includes(p)) || receipt.kept['never-remove'] !== 1 || receipt.kept['git-unreadable'] !== 1 || receipt.kept['commits-only-here'] !== 2) {
      return { ok: false, reason: 'Cleanup failed to preserve unreadable or uniquely referenced work and remove the saved clone', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];