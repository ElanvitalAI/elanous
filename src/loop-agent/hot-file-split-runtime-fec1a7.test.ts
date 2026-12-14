import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

test('runtime delegates subject recovery and tick graph to responsibility modules', () => {
  const base = new URL('.', import.meta.url);
  for (const name of ['runtime-subject.ts', 'runtime-tick-graph.ts']) {
    expect(existsSync(new URL(name, base))).toBe(true);
    expect(readFileSync(new URL('runtime.ts', base), 'utf8')).toContain(name.replace('.ts', '.js'));
  }
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';

for (const seed of [1, 7, 42]) test(`supervisors shard: loss and recovery seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'runtime-split-'));
  try {
    const packRoot = resolve('src/ux-sim/worlds');
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'HOT-FILE-SPLIT-RUNTIME-FEC1A7', seed, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/hot-file-split-runtime-fec1a7.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
