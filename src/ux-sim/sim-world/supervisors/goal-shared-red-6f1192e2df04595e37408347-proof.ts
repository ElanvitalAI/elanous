import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ladderScene } from '../fleet/capsule-isolation-ladder.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-6F1192E2DF04595E37408347-PROOF',
  title: 'Mixed capsule ladder remains green',
  async run(ctx) {
    const real = join(ctx.universeRoot, 'real');
    const alias = join(ctx.universeRoot, 'alias');
    mkdirSync(real, { recursive: true });
    symlinkSync(real, alias);
    const pr = join(real, 'unrelated-pr');
    const git = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    const result = await ladderScene(real, 'mixed', false, join(alias, 'state'), repo => {
      git(repo, 'worktree', 'add', '-qb', 'unrelated-pr', pr);
      writeFileSync(join(pr, 'note'), 'unrelated committed change\n');
      git(pr, 'add', 'note');
      git(pr, 'commit', '-qm', 'unrelated pull request');
      writeFileSync(join(pr, 'pending'), 'unrelated pending change\n');
      git(pr, 'add', 'pending');
      writeFileSync(join(pr, 'note'), 'unrelated unstaged change\n');
    });
    const note = readFileSync(join(real, 'repo', 'note'), 'utf8');
    const committed = git(pr, 'show', 'HEAD:note');
    const staged = git(pr, 'show', ':pending');
    const unstaged = readFileSync(join(pr, 'note'), 'utf8');
    const status = git(pr, 'status', '--porcelain');
    ctx.recorder.event('mixed-ladder', { ...result, note, committed, staged, unstaged, status });
    if (!result.ok || JSON.stringify(result.counts) !== '[8,4,3,2]' || result.folders !== 2)
      return simWorldFailure('mixed ladder mismatch', JSON.stringify(result));
    if (note !== 'base' || committed !== 'unrelated committed change\n' || staged !== 'unrelated pending change\n'
      || unstaged !== 'unrelated unstaged change\n' || status !== ' M note\nA  pending\n')
      return simWorldFailure('unrelated pull request changed', JSON.stringify({ note, committed, staged, unstaged, status }));
    return { ok: true as const };
  },
}];
