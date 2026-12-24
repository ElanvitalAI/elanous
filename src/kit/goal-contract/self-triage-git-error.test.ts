import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSelfTriagePolicy, runSelfTriage } from './self-triage.js';

const policy = loadSelfTriagePolicy();

async function failure(command: string, action: string, installGit = true): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'triage-git-'));
  const oldPath = process.env.PATH;
  try {
    if (installGit) writeFileSync(join(dir, 'git'), `#!/bin/sh\nif [ "$1" = "${command}" ]; then ${action}; fi\nprintf 'base\\n'\n`, { mode: 0o755 });
    process.env.PATH = dir;
    try {
      await runSelfTriage({ cwd: dir, base: 'base', ledgerPath: join(dir, 'receipt'), policy });
      throw new Error('Expected git to fail');
    } catch (error) {
      return (error as Error).message;
    }
  } finally {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [command, prefix] of [
  ['merge-base', 'self-triage: merge-base base failed:'],
  ['diff', 'self-triage: git diff failed:'],
  ['ls-files', 'self-triage: git ls-files failed:'],
]) {
  test(`${command} reports a silent exit code`, async () => {
    expect(await failure(command, 'exit 128')).toBe(`${prefix} exit 128`);
  });
  test(`${command} reports a signal`, async () => {
    expect(await failure(command, 'kill -TERM $$')).toBe(`${prefix} signal SIGTERM`);
  });
  test(`${command} preserves trimmed stderr`, async () => {
    expect(await failure(command, "printf '  git error words  \\n' >&2; exit 128")).toBe(`${prefix} git error words`);
  });
}

test('reports a spawn error when git cannot be started', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'triage-no-git-'));
  try {
    const error = spawnSync('git', [], { cwd: dir, env: { ...process.env, PATH: dir }, encoding: 'utf8' }).error;
    expect(error?.message).toBeTruthy();
    expect(await failure('merge-base', '', false)).toBe(`self-triage: merge-base base failed: ${error!.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
