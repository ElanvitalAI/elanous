import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('reading an empty fleet in a fresh process does not load the graph runner', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-read-startup-'));
  try {
    const module = join(import.meta.dir, 'spot-workers.ts');
    const script = `import { loadFleet } from ${JSON.stringify(module)};
      const fleet = loadFleet(${JSON.stringify(root)});
      console.log(JSON.stringify({ workers: fleet.workers.length, runnerLoaded: Object.keys(require.cache).some(p => p.endsWith(${JSON.stringify(join('graph-runner', 'runner.ts'))})) }));`;
    const child = Bun.spawnSync([process.execPath, '-e', script]);
    expect(child.exitCode).toBe(0);
    expect(child.stderr.toString()).toBe('');
    expect(JSON.parse(child.stdout.toString())).toEqual({ workers: 0, runnerLoaded: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
