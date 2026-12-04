import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

test('stdin commit messages are explicitly refused without creating a commit', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'eln-commit-stdin-'));
  try {
    expect(spawnSync('git', ['init', '-q'], { cwd }).status).toBe(0);
    writeFileSync(join(cwd, 'file.txt'), 'content\n');
    expect(spawnSync('git', ['add', 'file.txt'], { cwd }).status).toBe(0);
    for (const args of [['-F', '-'], ['-F-'], ['--file=-'], ['--file', '-'], ['-qF-'], ['--fil=-']]) {
      const result = await simCli(['git', 'commit', ...args], {
        mode: 'spawn', allowPaths: [['git', 'commit']], cwd, stateRoot: join(cwd, 'state'), stdinText: 'subject\n\nCo-authored-by: Test <test@example.com>\n',
        env: { HOME: cwd, XDG_CONFIG_HOME: join(cwd, 'config'), XDG_STATE_HOME: join(cwd, 'state'), GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com', ELANOUS_AUTHOR_RUNTIME: 'eln', ELANOUS_SUPPRESS_XDG_WARNING: '1' },
        timeoutMs: 60000,
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('stdin commit messages are not supported');
      expect(spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd }).status).toBe(128);
    }
    writeFileSync(join(cwd, 'message.txt'), 'literal subject\n\nCo-authored-by: Test <test@example.com>\n');
    const valid = await simCli(['git', 'commit', '-F', 'message.txt'], {
      mode: 'spawn', allowPaths: [['git', 'commit']], cwd, stateRoot: join(cwd, 'state'),
      env: { HOME: cwd, XDG_CONFIG_HOME: join(cwd, 'config'), XDG_STATE_HOME: join(cwd, 'state'), GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com', ELANOUS_AUTHOR_RUNTIME: 'eln', ELANOUS_SUPPRESS_XDG_WARNING: '1' },
      timeoutMs: 60000,
    });
    expect(valid.exitCode).toBe(0);
    const message = spawnSync('git', ['log', '-1', '--format=%B'], { cwd, encoding: 'utf8' });
    expect(message.stdout).toContain('literal subject\n\nCo-authored-by: Test <test@example.com>');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 60000);
