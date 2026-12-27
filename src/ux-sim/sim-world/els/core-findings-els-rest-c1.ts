// CORE-FINDINGS-ELS-REST-C1 — exercise Git label invalidation with real filesystem watch events.
// Done-when: shared object and linked-worktree index writes do not trigger a main-worktree label probe;
// a main-worktree tracked-file edit triggers a probe and updates its cached label from clean to dirty.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitLabels, gitLabelRunner, labelWatches } from '../../../els/git-label.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const tick = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-ELS-REST-C1',
  title: 'Main worktree ignores unrelated shared Git writes but tracks its own changes',
  async run(ctx) {
    const universe = mkdtempSync(join(ctx.universeRoot, 'git-label-c1-'));
    const work = join(universe, 'main');
    const linked = join(universe, 'linked');
    mkdirSync(work, { recursive: true });
    let labels: ReturnType<typeof createGitLabels> | undefined;
    try {
      const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim();
      git(work, 'init', '-b', 'main');
      git(work, 'config', 'user.email', 'sim@elanous.local');
      git(work, 'config', 'user.name', 'SimKit');
      writeFileSync(join(work, 'tracked.txt'), 'clean');
      git(work, 'add', '.');
      git(work, 'commit', '-m', 'seed');
      git(work, 'worktree', 'add', linked, '-b', 'linked');
      const root = realpathSync(work);
      const gitDir = join(root, '.git');
      const watches = labelWatches(root, { gitDir, commonGitDir: gitDir });
      const rootWatch = watches.find(watch => watch.dir === root);
      const pathsSeparated = rootWatch?.recursive === false &&
        watches.every(watch => watch.recursive === false || watch.dir === join(gitDir, 'refs')) &&
        !watches.some(watch => watch.dir.startsWith(join(gitDir, 'objects')) || watch.dir.startsWith(join(gitDir, 'worktrees')));

      let calls = 0;
      labels = createGitLabels(async cwd => { calls++; return gitLabelRunner(cwd); }, undefined, undefined, undefined, 0);
      const waitFor = async (predicate: () => boolean): Promise<boolean> => {
        for (let i = 0; i < 150 && !predicate(); i++) {
          labels?.refresh([root]);
          await tick(20);
        }
        return predicate();
      };
      const initialReady = await waitFor(() => labels?.labelFor(root)?.dirty === false);
      if (!initialReady) return simWorldFailure('initial clean Git label did not arrive', 'initial clean Git label did not arrive');
      await tick(120);
      labels.refresh([root]);
      await tick(40);
      const baselineCalls = calls;

      // Write a new shared object and the linked worktree's private index through real Git commands.
      const blob = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], { input: 'linked-only object\n' }).toString().trim();
      git(linked, 'update-index', '--add', '--cacheinfo', '100644', blob, 'linked-only.txt');
      await tick(160);
      labels.refresh([root]);
      await tick(80);
      const sharedWritesIgnored = calls === baselineCalls && labels.labelFor(root)?.dirty === false;

      writeFileSync(join(root, 'tracked.txt'), 'changed by main');
      const ownWriteAnswered = await waitFor(() => labels?.labelFor(root)?.dirty === true && calls > baselineCalls);
      ctx.recorder.event('git-label-watch', { pathsSeparated, sharedWritesIgnored, ownWriteAnswered, callsBefore: baselineCalls, callsAfter: calls });

      if (!pathsSeparated) return simWorldFailure('main worktree still has a recursive root or broad shared .git watch', 'main worktree still has a recursive root or broad shared .git watch');
      if (!sharedWritesIgnored) return simWorldFailure(`shared object or linked-index write invalidated main label: calls ${baselineCalls} -> ${calls}`, 'shared object or linked-index write invalidated main label');
      if (!ownWriteAnswered) return simWorldFailure('main tracked-file write did not refresh the dirty label', 'main tracked-file write did not refresh the dirty label');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`real filesystem watch scenario failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      labels?.refresh([]);
      try { rmSync(universe, { recursive: true, force: true }); } catch { /* scenario universe is disposable */ }
    }
  },
}];
