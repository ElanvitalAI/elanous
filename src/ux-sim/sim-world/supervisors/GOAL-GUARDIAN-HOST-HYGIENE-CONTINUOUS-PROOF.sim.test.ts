import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { runHandWtAge, liveHandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-GUARDIAN-HOST-HYGIENE-CONTINUOUS-PROOF.js';

test(simWorldScenarios[0]!.id, async () => {
  const universeRoot = mkdtempSync('/tmp/guardian-reap-');
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('normal mode also reaps published clones and linked trees, preserving unshipped work', () => {
  const homeDir = realpathSync(mkdtempSync('/tmp/guardian-git-'));
  try {
    const batch = join(homeDir, 'fleet-work', 'batch');
    const repo = join(homeDir, 'source');
    mkdirSync(batch, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
    git(homeDir, 'init', repo);
    const commit = (cwd: string) => git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'test');
    commit(repo);
    git(homeDir, 'clone', '--bare', repo, 'origin.git'); git(repo, 'remote', 'add', 'origin', join(homeDir, 'origin.git'));
    for (const name of ['clone', 'linked', 'pending', 'dirty']) {
      const tree = join(batch, name);
      if (name === 'linked') git(repo, 'worktree', 'add', '--detach', tree);
      else git(repo, 'clone', repo, tree);
      if (name === 'pending') commit(tree);
      if (name === 'dirty') writeFileSync(join(tree, 'edit'), 'preserve');
      writeFileSync(tree + '.out', `RESULT: ${name} pr=7 head=abc\n`);
    }
    const r = runHandWtAge({ root: join(homeDir, 'hands'), homeDir, apply: true }, {
      ...liveHandWtAgeDeps, now: () => new Date(Date.now() + 24 * 3600_000), freeMb: () => 64000, busyPaths: () => [],
    });
    expect(r.mode).toBe('normal');
    expect(r.removed.slice().sort()).toEqual(['clone', 'linked'].map(n => join(batch, n)));
    expect(existsSync(join(batch, 'pending')) && existsSync(join(batch, 'dirty', 'edit'))).toBe(true);
  } finally { rmSync(homeDir, { recursive: true, force: true }); }
});
