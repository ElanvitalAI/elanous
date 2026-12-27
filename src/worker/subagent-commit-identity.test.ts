import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchBash } from '../skills/tools/index.js';
import { liveCapsuleAgentOptions } from './fleet-subagent-capsule.js';

function repo(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'subagent-identity-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Original Author');
  git('config', 'user.email', 'author@example.invalid');
  return cwd;
}

test('concurrent body shells preserve separate committers and the original author', async () => {
  const dirs = [repo(), repo()];
  try {
    const results = await Promise.all(dirs.map((cwd, i) => dispatchBash({ command: 'git commit --allow-empty -qm work' }, {
      cwd, env: { GIT_COMMITTER_NAME: i === 0 ? 'CELL-ONE · batch 12345678' : 'CELL-TWO · batch 87654321' },
    })));
    expect(results.map(r => r.exitCode)).toEqual([0, 0]);
    const authors = dirs.map(cwd => execFileSync('git', ['show', '-s', '--format=%cn|%an'], { cwd, encoding: 'utf8' }).trim());
    expect(authors).toEqual(['CELL-ONE · batch 12345678|Original Author', 'CELL-TWO · batch 87654321|Original Author']);
  } finally { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); }
});

test('live subagent PTY shell receives the batch committer', async () => {
  const cwd = repo();
  try {
    const make = await liveCapsuleAgentOptions();
    const agent = make({ goal: 'do work', goalId: 'CELL-EXAMPLE', cwd, signal: new AbortController().signal,
      workdir: { run: '12345678-abcd', env: {}, workspace: { level: 'L2b' }, body: { id: 'one', artifactsDir: cwd, scratchDir: cwd } } as never });
    const result = await agent.dispatchTool!('PtyShellStart', { cmd: '/bin/sh', args: ['-c', 'git commit --allow-empty -qm work'], yield_time_ms: 3000 });
    expect(result).not.toHaveProperty('error');
    const author = execFileSync('git', ['show', '-s', '--format=%cn|%an'], { cwd, encoding: 'utf8' }).trim();
    expect(author).toBe('CELL-EXAMPLE · batch 12345678|Original Author');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 30_000);
