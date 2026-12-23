import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPackInSandbox, SIM_WORLD_PACK_ROOT, type SimWorldPackRequest } from '../kernel.js';
import { tmpdir } from 'node:os';
import { expect, test } from 'bun:test';

test('sandbox strips train paths before P0 autofire and exposes only the unlisted control', async () => {
  const root = mkdtempSync(join(tmpdir(), 'autofire-queue-'));
  const queue = join(root, 'operational.queue');
  const original = Buffer.from('48201|p0 keep this row\r\n\n');
  writeFileSync(queue, original);
  const request: SimWorldPackRequest = {
    world: 'judge', only: 'P0-REVIEW-AUTOFIRE', seed: 1, engine: 'graph',
    runDir: join(root, 'autofire'), packRoot: SIM_WORLD_PACK_ROOT,
    expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
  };
  // Probe the child before any CLI or scene can sanitize its environment. Report names only.
  const probe = join(root, 'paths.ts');
  writeFileSync(probe, `
    const leaks = Object.keys(process.env).filter(key => process.env[key] === ${JSON.stringify(queue)});
    console.log(JSON.stringify({ rows: [], events: leaks.map(key => ({
      kind: 'path-leak', detail: key + ': add its prefix to OPERATIONAL_ENV_PREFIXES in kernel.ts'
    })) }));
  `);
  const previous = process.env.LAND_TRAIN_QUEUE;
  try {
    process.env.LAND_TRAIN_QUEUE = queue;
    const paths = { LAND_TRAIN_QUEUE_LOCK: queue, LAND_TRAIN_FUTURE_PATH: queue };
    const check = await runPackInSandbox(request, root, { ...paths, SIM_UNLISTED_QUEUE: queue }, undefined, probe);
    const failures = check.events.filter(e => e.kind === 'path-leak').map(e => e.detail);
    expect(failures).toEqual(['SIM_UNLISTED_QUEUE: add its prefix to OPERATIONAL_ENV_PREFIXES in kernel.ts']);
    const result = await runPackInSandbox(request, root, paths);
    expect(readFileSync(queue)).toEqual(original);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ scenario: 'P0-REVIEW-AUTOFIRE', engine: 'graph', verdict: 'pass' });
  } finally {
    if (previous === undefined) delete process.env.LAND_TRAIN_QUEUE;
    else process.env.LAND_TRAIN_QUEUE = previous;
    rmSync(root, { recursive: true, force: true });
  }
}, 40000);
