// TRAIN-SERVE-LOOP-STARVE: the serve's green intake reads `gh api repos/{owner}/{repo}/pulls/N` asynchronously — gh resolves
// {owner}/{repo} in its cwd, so the async door must run gh in the target repo (LAND_TRAIN_REPO), not in the serve's own cwd.
import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGhCliWithResultAsync } from './gh-cli.js';

test('runGhCliWithResultAsync runs gh in opts.cwd (two repos: the caller cwd and the target differ)', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gh-async-cwd-')));
  const PATH = process.env.PATH;
  try {
    for (const d of ['bin', 'serve-cwd', 'target-repo']) mkdirSync(join(dir, d));
    // stub gh = the GitHub boundary: answers the directory it was started in
    writeFileSync(join(dir, 'bin', 'gh'), '#!/bin/sh\nprintf \'{"cwd":"%s"}\\n\' "$(pwd -P)"\n');
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    process.env.PATH = `${join(dir, 'bin')}:${PATH}`;
    const target = await runGhCliWithResultAsync(['api', 'repos/{owner}/{repo}/pulls/1'], { cwd: join(dir, 'target-repo') });
    expect(target.ok).toBe(true);
    expect(JSON.parse(target.stdout.toString())).toEqual({ cwd: join(dir, 'target-repo') });
    const here = await runGhCliWithResultAsync(['api', 'repos/{owner}/{repo}/pulls/1']);
    expect(JSON.parse(here.stdout.toString())).toEqual({ cwd: realpathSync(process.cwd()) });
  } finally { process.env.PATH = PATH; rmSync(dir, { recursive: true, force: true }); }
});
