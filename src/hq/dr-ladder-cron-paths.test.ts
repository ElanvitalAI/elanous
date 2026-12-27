import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('cron resolves paths and refuses failed, empty, or timed-out prerequisites', () => {
  const home = mkdtempSync(join(tmpdir(), 'ladder-cron-'));
  try {
    const bin = join(home, '.bun/bin');
    const eln = join(home, '.local/share/elanous/bin');
    const repo = join(home, 'repository with spaces');
    mkdirSync(bin, { recursive: true });
    mkdirSync(eln, { recursive: true });
    mkdirSync(repo);
    const executable = (file: string, body: string) => writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    executable(join(eln, 'eln'), 'test "$*" = "host path repo --absolute" || exit 2; case "$MODE" in repo-fail) exit 1;; repo-empty) exit 0;; esac; printf "%s\\n" "$REPO"');
    executable(join(bin, 'git'), 'test "$*" = "branch --show-current" && printf "%s\\n" "$BRANCH"');
    executable(join(bin, 'timeout'), 'test "$1" = 120 || exit 2; test "$MODE" != timeout || exit 124; shift; exec "$@"');
    executable(join(bin, 'bun'), 'if test "$1" = -e; then case "$MODE" in config-fail) exit 1;; config-empty) exit 0;; esac; printf "%s\\n" "$CONFIG"; else printf "%s\\n" "$PWD" "$@" > "$MARKER"; fi');
    const cron = readFileSync(join(import.meta.dir, 'dr-ladder.cron'), 'utf8').trim().replace(/^2-57\/5 \* \* \* \* /, '');
    const run = (mode: string, branch = 'main') => {
      const marker = join(home, `marker-${mode}-${branch}`);
      const result = spawnSync('/bin/sh', ['-c', cron], { cwd: home, encoding: 'utf8', env: {
        HOME: home, PATH: bin, REPO: repo, CONFIG: join(home, 'config with spaces'), MARKER: marker, MODE: mode, BRANCH: branch,
      } });
      return { result, marker };
    };
    const good = run('good');
    expect(good.result.status).toBe(0);
    expect(readFileSync(good.marker, 'utf8')).toBe(`${repo}\nsrc/hq/dr-ladder.ts\n--config-dir\n${home}/config with spaces\n`);
    for (const mode of ['repo-fail', 'repo-empty', 'config-fail', 'config-empty', 'timeout']) {
      const attempt = run(mode);
      expect(attempt.result.status).not.toBe(0);
      expect(() => readFileSync(attempt.marker)).toThrow();
    }
    const wrongBranch = run('wrong-branch', 'other');
    expect(wrongBranch.result.status).not.toBe(0);
    expect(() => readFileSync(wrongBranch.marker)).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
