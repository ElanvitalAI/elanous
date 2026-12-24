import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { type SimWorldScenario } from '../types.js';

export function runRefusal(root: string) {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); writeFileSync(join(repo, 'main'), 'main'); git('add', '.'); git('commit', '-qm', 'main');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--orphan', 'target'); git('rm', '-q', '-rf', '.');
  writeFileSync(join(repo, 'target'), 'target'); git('add', '.'); git('commit', '-qm', 'target');
  const target = git('rev-parse', 'HEAD'); git('checkout', '-q', '--detach', base);
  git('merge', '-q', '--allow-unrelated-histories', '--no-edit', target);
  const head = git('rev-parse', 'HEAD');
  const hook = installCapsulePush(repo)!;
  writeFileSync(join(hook, 'repair-head'), target); writeFileSync(join(hook, 'repair-base'), base);
  const run = spawnSync('bun', [join(hook, 'check.ts')], { cwd: repo, input: `refs/heads/work ${head} refs/heads/work ${'0'.repeat(40)}\n`, encoding: 'utf8' });
  return { status: run.status, message: readFileSync(join(hook, 'diff-refused'), 'utf8') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-2D814982717FCBF40A56-339', title: 'A repair refusal preserves the Git cause',
  async run(ctx) {
    const result = runRefusal(ctx.universeRoot);
    ctx.recorder.event('repair-refusal', result);
    assert.equal(result.status, 1);
    assert.match(result.message, /fatal: .*no merge base/i);
    return { ok: true };
  },
}];
