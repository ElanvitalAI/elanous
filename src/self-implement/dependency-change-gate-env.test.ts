import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fixture(check: (cwd: string) => void): void {
  const cwd = mkdtempSync(join(tmpdir(), 'dependency-change-gate-'));
  try {
    writeFileSync(join(cwd, 'tsconfig.json'), '{}');
    mkdirSync(join(cwd, 'apps/pwa/node_modules/next'), { recursive: true });
    writeFileSync(join(cwd, 'apps/pwa/node_modules/next/package.json'), '{}');
    check(cwd);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

test('PWA build child does not inherit the production dispatch identity', () => fixture((cwd) => {
    const dir = join(cwd, 'bin');
    mkdirSync(dir);
    const bun = join(dir, 'bun');
    writeFileSync(bun, '#!/bin/sh\n[ "$ELANOUS_CAPSULE_PROD_DISPATCH" = "" ] || { echo inherited-dispatch >&2; exit 1; }\n');
    chmodSync(bun, 0o755);
    // Launch a real Bun process: the test preload otherwise replaces child environments with its startup snapshot.
    const script = `import { runDependencyChangeGate } from ${JSON.stringify(join(import.meta.dir, 'dependency-change-gate.ts'))};
      const result = runDependencyChangeGate({ cwd: process.cwd(), changedFiles: ['apps/pwa/page.tsx'] });
      console.log(JSON.stringify({ result, marker: process.env.ELANOUS_CAPSULE_PROD_DISPATCH }));`;
    const child = spawnSync(process.execPath, ['-e', script], {
      cwd, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ELANOUS_CAPSULE_PROD_DISPATCH: '1' }, encoding: 'utf8',
    });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toMatchObject({
      result: { ran: true, passed: true, measured: true, failures: [] }, marker: '1',
    });
  }));
