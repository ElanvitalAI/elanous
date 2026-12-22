import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const seed of [1, 2]) for (const suffix of ['', '-STALE-HEAD', '-CONCURRENT-WRITER']) test(`queue stuck ${suffix} seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'queue-stuck-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: `GOAL-IMMUNE-QUEUE-CAR-STUCK-HEAL-PROOF${suffix}`, seed, engine: 'graph',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-queue-car-stuck-heal-proof.json'), expectBaseFile: null, runDir });
    expect(out.rows).toHaveLength(1);
    expect(out.rows.map(r => [r.actual, r.verdict, r.diffFirstLine])).toEqual(Array.from({ length: 1 }, () => ['pass', 'pass', null]));
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
