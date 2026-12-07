import { detectRemoteChange } from '../../../github/gh-change-detector.js';
import type { GitRunner } from '../../../git-fs/retry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-QUOTA-BURN-1204-2',
  title: 'Remote change detection uses git rather than GitHub API polling',
  async run(ctx) {
    const calls: string[][] = [];
    const unchangedRunner: GitRunner = args => {
      calls.push(args);
      return { status: 0, stdout: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/heads/main\n', stderr: '' };
    };
    const unchanged = detectRemoteChange(ctx.universeRoot, 'origin', 'refs/heads/main', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', unchangedRunner);
    const firstCalls = calls.splice(0);
    const changedRunner: GitRunner = args => {
      calls.push(args);
      return { status: 0, stdout: args[0] === 'ls-remote'
        ? 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\trefs/heads/main\n'
        : '* 0000000000000000000000000000000000000000 cccccccccccccccccccccccccccccccccccccccc FETCH_HEAD\n', stderr: '' };
    };
    const changed = detectRemoteChange(ctx.universeRoot, 'origin', 'refs/heads/main', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', changedRunner);
    ctx.recorder.event('git.change-detection', { unchanged, firstCalls, changed, changedCalls: calls });
    const actual = JSON.stringify({ unchanged, firstCalls, changed, changedCalls: calls });
    const expected = JSON.stringify({
      unchanged: { changed: false, sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      firstCalls: [['ls-remote', '--refs', '--', 'origin', 'refs/heads/main']],
      changed: { changed: true, sha: 'cccccccccccccccccccccccccccccccccccccccc' },
      changedCalls: [['ls-remote', '--refs', '--', 'origin', 'refs/heads/main'], ['fetch', '--porcelain', '--verbose', '--no-tags', '--no-recurse-submodules', '--', 'origin', 'refs/heads/main']],
    });
    if (actual !== expected) return { ok: false, reason: 'Git commands or fetched tip differ', diff: `expected ${expected}; got ${actual}` };
    return { ok: true };
  },
}];
