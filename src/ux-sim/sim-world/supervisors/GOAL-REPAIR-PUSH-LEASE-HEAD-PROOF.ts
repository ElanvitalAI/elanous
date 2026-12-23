import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repairPushBack } from '../../../worker/capsule-repair-target.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-PUSH-LEASE-HEAD-PROOF',
  title: 'Repair push rejects a rewound PR head',
  async run(ctx) {
    try {
      const remote = join(ctx.universeRoot, 'remote.git');
      const work = join(ctx.universeRoot, 'work');
      mkdirSync(work, { recursive: true });
      const git = (cwd: string, args: readonly string[]) => execFileSync('git', [...args], {
        cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, HOME: ctx.universeRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
      });
      git(ctx.universeRoot, ['init', '--bare', '-q', remote]);
      git(work, ['init', '-q']);
      git(work, ['config', 'user.name', 'Sim']);
      git(work, ['config', 'user.email', 'sim@example.invalid']);
      git(work, ['remote', 'add', 'origin', remote]);
      writeFileSync(join(work, 'file'), 'ancestor');
      git(work, ['add', 'file']); git(work, ['commit', '-qm', 'ancestor']);
      const ancestor = git(work, ['rev-parse', 'HEAD']).trim();
      writeFileSync(join(work, 'file'), 'verified');
      git(work, ['commit', '-qam', 'verified']);
      const verified = git(work, ['rev-parse', 'HEAD']).trim();
      git(work, ['push', '-q', 'origin', 'HEAD:refs/heads/pr']);
      writeFileSync(join(work, 'file'), 'repair');
      git(work, ['commit', '-qam', 'repair']);
      // The owner rewinds after verification; an ordinary push would be a fast-forward from ancestor.
      git(work, ['push', '-q', '--force', 'origin', `${ancestor}:refs/heads/pr`]);
      const result = repairPushBack({ target: { pr: 17, branch: 'pr', head: verified }, checkouts: [work],
        remote: 'origin', repo: work, push: true, ops: { git } });
      assert.equal(result.pushed, null);
      assert.equal(result.reached, false);
      assert.equal(result.remoteHead, ancestor);
      assert.equal(git(work, ['ls-remote', 'origin', 'refs/heads/pr']).split(/\s+/)[0], ancestor);
      assert.match(result.line, /head-moved/);
      ctx.recorder.event('rewind-rejected', { pushed: result.pushed, reached: result.reached });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'rewind lease', diff: String(e) }; }
  },
}];
