import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGhCliWithResult, runGhCliWithResultAsync } from './gh-cli.js';

test('gateway stamps a pinned head exactly once, skips short heads and refuses manual status writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-stamp-'));
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, ELANOUS_ACTOR: 'graph:land-graph/run',
      PATH: root, CALLS: join(root, 'calls') });
    const bin = join(root, 'gh');
    writeFileSync(bin, '#!/bin/sh\necho "$*" >> "$CALLS"\n', { mode: 0o755 });
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const merge = ['pr', 'merge', '37', '--squash', '--match-head-commit', head, '--repo', 'org/repo'];
    expect(runGhCliWithResult(merge, { bin }).exitCode).toBe(0);
    expect((await runGhCliWithResultAsync(['pr', 'merge', '37', '--match-head-commit', 'abc'])).exitCode).toBe(0);
    process.env.ELANOUS_ACTOR = 'seat:OP';
    const api = ['api', '-X', 'POST', 'repos/org/repo/statuses/' + head];
    expect(runGhCliWithResult([...api, '-fcontext=elanous/land-train'], { bin }).exitCode).toBe(1);
    expect((await runGhCliWithResultAsync([...api, '--input=file.json'])).exitCode).toBe(1);
    expect(runGhCliWithResult([...api, '-f', 'context=ci'], { bin }).exitCode).toBe(1);
    expect(readFileSync(join(root, 'calls'), 'utf8').trim().split('\n')).toEqual([
      'api -X POST repos/org/repo/statuses/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa -f state=success -f context=elanous/land-train -f description=land train · PR #37',
      'pr merge 37 --squash --match-head-commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --repo org/repo',
      'pr merge 37 --match-head-commit abc',
    ]);
  } finally {
    for (const key of ['ELANOUS_STATE_DIR', 'ELANOUS_CONFIG_DIR', 'ELANOUS_ACTOR', 'PATH', 'CALLS']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(root, { recursive: true, force: true });
  }
});
