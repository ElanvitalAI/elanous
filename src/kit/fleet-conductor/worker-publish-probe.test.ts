import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('a failed recovery branch probe reports the transport error and stops publication', () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-probe-'));
  const calls = join(root, 'calls');
  try {
    // Fake only Git: the real publication function handles a rejected first push and a failed remote read.
    writeFileSync(join(root, 'git'), `#!/bin/sh\nprintf '%s\\n' "$1" >> "$PROBE_CALLS"\ncase "$1" in\n  check-ref-format) exit 0 ;;\n  rev-parse) printf '%040d\\n' 1 ;;\n  push) echo '! [rejected] (fetch first)' >&2; exit 1 ;;\n  ls-remote) echo 'fatal: simulated transport failure' >&2; exit 128 ;;\n  *) exit 99 ;;\nesac\n`, { mode: 0o755 });
    const module = fileURLToPath(new URL('./worker-publish.ts', import.meta.url));
    const child = spawnSync(process.execPath, ['-e', `import { publishWorkerHead } from ${JSON.stringify(module)}; console.log(JSON.stringify(publishWorkerHead('fleet/test')));`], { encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}`, PROBE_CALLS: calls } });
    expect(child.status).toBe(0);
    const result = JSON.parse(child.stdout);
    expect({ result, calls: readFileSync(calls, 'utf8').trim().split('\n') }).toEqual({ result: { ok: false, detail: 'recovery branch read failed: fatal: simulated transport failure\n' }, calls: ['check-ref-format', 'rev-parse', 'push', 'ls-remote'] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
