import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

test.each([
  { args: ['push', 'origin', 'fixture'], script: '[ "$1" = push ] && exit 1; exit 2', status: 1, cause: '[git] Git exited without a diagnostic' },
  { args: ['status'], script: "printf '  \\n' >&2; exit 2", status: 2, cause: '[git] Git exited without a diagnostic' },
  { args: ['status'], script: "printf 'fatal: test remote refused connection' >&2; exit 128", status: 128, cause: 'fatal: test remote refused connection' },
  { args: ['commit', '-F', '-'], script: 'exit 0', status: 1, cause: '[git] commit FAILED rc=1: stdin commit messages are not supported; use -F <file> or -m <message>' },
])('reports a cause on stderr for exit $status', async ({ args, script, status, cause }) => {
  const root = mkdtempSync(join(tmpdir(), 'git-wrapper-silent-'));
  try {
    writeFileSync(join(root, 'git'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const result = await simCli(['git', ...args], {
      mode: 'spawn',
      allowPaths: [['git']],
      stateRoot: root,
      cwd: root,
      env: { PATH: root, HOME: root },
    });
    expect(result.exitCode).toBe(status);
    expect(result.stdout).toBe('');
    expect(result.stderr.split('\n')).toContain(cause);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
