import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { createTempGitRepo } from '../../temp-git-repo.js';
import type { SimWorldScenario } from '../types.js';

const policy = parse(readFileSync(new URL(
  '../../worlds/packs/supervisors/git-wrapper-push-shape-proof.yaml', import.meta.url,
), 'utf8')).fixture as {
  entrypoint: string;
  timeoutMs: number;
  branch: string;
  quietBranch: string;
  wrongCase: string;
  headBranch: string;
  previewBranch: string;
  commitMessage: string;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GIT-WRAPPER-PUSH-SHAPE-PROOF',
  title: 'Read back real branch pushes in the test universe and diagnose dry runs and case mismatches',
  async run(ctx) {
    const fixture = createTempGitRepo({ branch: policy.branch, commits: [{ message: policy.commitMessage }] });
    try {
      const git = (args: string[]) => fixture.git(fixture.repo, args).trim();
      git(['branch', policy.quietBranch]);
      const sha = git(['rev-parse', 'HEAD']);
      const ref = (branch: string) => `refs/heads/${branch}`;
      const readRemote = (branch: string) => git(['ls-remote', 'origin', ref(branch)]);
      const cases = [
        { args: ['origin', policy.branch], branch: policy.branch },
        { args: ['-q', 'origin', policy.quietBranch], branch: policy.quietBranch },
        { args: ['origin', `HEAD:${ref(policy.headBranch)}`], branch: policy.headBranch },
        { args: ['--dry-run', 'origin', `HEAD:${ref(policy.previewBranch)}`], branch: policy.previewBranch, preview: true },
        { args: ['-q', 'origin', policy.wrongCase], branch: policy.wrongCase, wrongCase: true },
      ];
      const env: NodeJS.ProcessEnv = {
        ...fixture.gitEnv,
        NODE_ENV: 'test',
        HOME: ctx.universeRoot,
        XDG_CONFIG_HOME: join(ctx.universeRoot, '.config'),
        XDG_STATE_HOME: join(ctx.universeRoot, '.local', 'state'),
        ELANOUS_SUPPRESS_XDG_WARNING: '1',
      };
      for (const test of cases) {
        const result = spawnSync(process.execPath, [
          resolve(import.meta.dir, policy.entrypoint), '--test', 'git', 'push', ...test.args,
        ], { cwd: fixture.repo, env, encoding: 'utf8', timeout: policy.timeoutMs });
        const receipt = test.wrongCase
          ? `branch name case mismatch: ${policy.wrongCase} matches ${policy.branch}`
          : test.preview ? '[git] push dry-run ok rc=0'
            : `[git] push ok rc=0 verification=ls-remote ref=${ref(test.branch)}`;
        const remote = readRemote(test.branch);
        const expectedRemote = test.preview || test.wrongCase ? '' : `${sha}\t${ref(test.branch)}`;
        const ok = !result.error && (test.wrongCase ? result.status !== 0 : result.status === 0)
          && result.stderr.includes(receipt) && !result.stderr.includes('PARTIAL_OUTCOME')
          && remote === expectedRemote;
        ctx.recorder.event('sup:git-wrapper-push-shape', { args: test.args, status: result.status, remote, ok });
        if (!ok) return { ok: false, diff: `${test.args.join(' ')}: ${result.error ?? result.stderr}\nremote: ${remote}` };
      }
      return { ok: true };
    } finally {
      fixture.cleanup();
    }
  },
}];
