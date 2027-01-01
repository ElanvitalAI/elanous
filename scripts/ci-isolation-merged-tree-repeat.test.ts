import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('the full-tree isolation CLI gives the same passing result in concurrent processes', async () => {
  const cwd = resolve(import.meta.dir, '..');
  async function run() {
    const child = Bun.spawn([process.execPath, 'scripts/ci-isolation-hardcode-gate.ts'], {
      cwd, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect(exit).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toMatch(/\[isolation-gate\] scanned \d+ files; \d+ hardcoding observation\(s\)\./);
    expect(stdout).toContain('[isolation-gate] PASS');
    return stdout;
  }
  const [first, second] = await Promise.all([run(), run()]);
  expect(first).toBe(second);
  const repeated = await run();
  expect(repeated).toBe(first);
}, 120_000);

test('both readiness scenes have distinct registrations and pass through the world runner', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'readiness-scenes-'));
  try {
    for (const [worldId, only] of [
      ['ops', 'OPS-SPOT-FIXED-READINESS-DIFF'],
      ['supervisors', 'SPOT-FIXED-READINESS-DIFF'],
    ] as const) {
      const result = await runSimWorlds({ stateRoot, runId: only, worldId, only, seed: 1,
        engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
        ['legacy', 'green', 'pass', 'pass'],
        ['graph', 'green', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
