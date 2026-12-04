import { describe, expect, test } from 'bun:test';

import { createToolCwdResolver } from './tool-cwd.js';

type Deps = NonNullable<Parameters<typeof createToolCwdResolver>[1]>;
type MadeWorktree = ReturnType<NonNullable<Deps['createWorktree']>>;

// USER-FOLDER-NO-GIT (대표 12-04 «git 없는 가정도 잘 처리») — a chat bound to a plain folder can write.
describe('createToolCwdResolver · write cwd', () => {
  const base = { cwd: '/home/u/kd-plain', instanceKind: 'prod' as const, envToolCwd: undefined };

  test('a plain (non-git) folder writes in the folder itself and never creates a worktree', () => {
    let worktrees = 0;
    const r = createToolCwdResolver({ tools: 'all' }, {
      ...base,
      resolveMainRepoRoot: () => null,
      createWorktree: () => { worktrees += 1; throw new Error('no worktree in a plain folder'); },
    });
    expect(r.resolveWriteCwd()).toBe('/home/u/kd-plain');
    expect(r.resolveWriteCwd()).toBe('/home/u/kd-plain');
    expect(worktrees).toBe(0);
  });

  test('a git checkout still isolates the first write on its own worktree', () => {
    const made: string[] = [];
    const r = createToolCwdResolver({ tools: 'all' }, {
      ...base,
      cwd: '/home/u/repo/sub',
      resolveMainRepoRoot: () => '/home/u/repo',
      configuredWorktreeRoot: () => '/wt',
      branch: () => 'tool-write/x',
      createWorktree: (o) => { made.push(o.branch); return { path: '/wt/x' } as unknown as MadeWorktree; },
    });
    expect(r.resolveWriteCwd()).toBe('/wt/x/sub');
    expect(made).toEqual(['tool-write/x']);
  });
});
