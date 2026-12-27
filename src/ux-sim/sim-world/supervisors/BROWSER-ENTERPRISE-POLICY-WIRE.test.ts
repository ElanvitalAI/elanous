import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const repo = resolve(import.meta.dir, '../../../..');
test('enterprise policy wire scene passes on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-browser-policy-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: join(repo, 'src/ux-sim/worlds'), only: 'BROWSER-ENTERPRISE-POLICY-WIRE',
      seed: 1, engine: 'both', expectFile: join(repo, 'src/ux-sim/worlds/expect/supervisors/BROWSER-ENTERPRISE-POLICY-WIRE.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map((r) => ({ engine: r.engine, actual: r.actual, verdict: r.verdict })))
      .toEqual([{ engine: 'legacy', actual: 'pass', verdict: 'pass' }, { engine: 'graph', actual: 'pass', verdict: 'pass' }]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);
