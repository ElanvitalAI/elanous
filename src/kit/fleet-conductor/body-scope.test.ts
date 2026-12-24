import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bodyScopeFunction } from './body-scope.js';

/** Two bodies started with played system commands, so the answer is the same whichever system runs the test. */
function start(os: 'Linux' | 'Darwin') {
  const dir = mkdtempSync(join(tmpdir(), 'body-scope-'));
  const bin = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\n${text}\n`); chmodSync(p, 0o755); };
  bin('uname', `echo ${os}`);
  bin('awk', `case "$1" in *MemTotal*) echo ${64 * 1024 ** 3};; *) exec /usr/bin/awk "$@";; esac`); // not-policy: the played server has 64 GB
  bin('loginctl', 'echo yes');
  bin('systemctl', `
shift
case "$1" in
 show-environment|start) exit 0;;
 show) case "$4" in MemoryMax) cat "$STUB_DIR/mem" 2>/dev/null || echo infinity;; MemorySwapMax) cat "$STUB_DIR/swap" 2>/dev/null || echo infinity;; TasksMax) cat "$STUB_DIR/tasks" 2>/dev/null || echo infinity;; esac;;
 set-property) echo set >> "$STUB_DIR/sets"; for x in "$@"; do case "$x" in MemoryMax=*) echo "\${x#*=}" > "$STUB_DIR/mem";; MemorySwapMax=*) echo "\${x#*=}" > "$STUB_DIR/swap";; TasksMax=*) echo "\${x#*=}" > "$STUB_DIR/tasks";; esac; done;;
esac`);
  bin('flock', 'exit 0');
  bin('systemd-run', `case "$*" in *' -- true') exit 0;; esac; printf '%s\\n' "$1 $2 $3 $4 $5" >> "$STUB_DIR/scopes"; while [ "$1" != -- ]; do shift; done; shift; "$@"`);
  const script = `${bodyScopeFunction()}\neln_body_start printf 'body\\n'\neln_body_start printf 'body\\n'`;
  const run = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STUB_DIR: dir, XDG_RUNTIME_DIR: dir } });
  return { dir, run };
}

test('shared slice is configured once and each command runs in a scope', () => {
  const { dir, run } = start('Linux');
  expect(run.status).toBe(0);
  expect(run.stdout).toBe('body\nbody\n');
  expect(readFileSync(join(dir, 'sets'), 'utf8')).toBe('set\n');
  expect(readFileSync(join(dir, 'scopes'), 'utf8').trim().split('\n')).toHaveLength(2);
  expect(readFileSync(join(dir, 'scopes'), 'utf8')).toContain('--slice=eln-bodies.slice --property=OOMPolicy=continue');
});

test('a Mac has no such limit: both bodies run as before, and it says so', () => {
  const { dir, run } = start('Darwin');
  expect([run.status, run.stdout]).toEqual([0, 'body\nbody\n']);
  expect(run.stderr).toContain('server has no body limit');
  expect(existsSync(join(dir, 'scopes'))).toBe(false);
});
