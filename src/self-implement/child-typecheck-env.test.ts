import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TSC_HEAP_MB } from '../typecheck-ratchet.js';
import { loadFleetPoolPolicy } from '../worker/fleet-pool.js';
import { changedFileTypecheck } from './seams.js';

test('the default changed-file compiler receives the repo heap above the capsule body budget', () => {
  const budgetMb = loadFleetPoolPolicy().bodies['child-harness'].rssMb;
  const cwd = mkdtempSync(join(tmpdir(), 'child-tsc-heap-'));
  const { PATH, NODE_OPTIONS, ELANOUS_TSC_SLOT_DIR } = process.env;
  try {
    execFileSync('git', ['init', '-q'], { cwd });
    writeFileSync(join(cwd, 'a.ts'), 'export const a = 1;');
    writeFileSync(join(cwd, 'tsconfig.gate.json'), '{"files":["a.ts"]}');
    writeFileSync(join(cwd, 'bunx'), `#!/bin/sh
[ "$1" = tsc ] || exit 1
printf '%s' "$NODE_OPTIONS" > compiler-options
`, { mode: 0o755 });
    process.env.PATH = `${cwd}:${PATH}`;
    process.env.NODE_OPTIONS = `--max-old-space-size=${budgetMb} --enable-source-maps`;
    process.env.ELANOUS_TSC_SLOT_DIR = join(cwd, 'slots');

    const verdict = changedFileTypecheck(cwd, ['a.ts']);
    expect(verdict).toMatchObject({ passed: true, executed: true, checked: 1 });
    const options = readFileSync(join(cwd, 'compiler-options'), 'utf8');
    expect(options.match(/--max-old-space-size=\d+/g)).toEqual([`--max-old-space-size=${TSC_HEAP_MB}`]);
    expect(TSC_HEAP_MB).toBeGreaterThan(budgetMb);
    expect(options).toContain('--enable-source-maps');
  } finally {
    for (const [key, value] of Object.entries({ PATH, NODE_OPTIONS, ELANOUS_TSC_SLOT_DIR })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(cwd, { recursive: true, force: true });
  }
});
