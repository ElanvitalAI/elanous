import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { scenarioId } from './schedule-night-chain-fu.js';

test('night-chain migration stages triggers while the synthetic crontab stays unchanged', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-night-chain-'));
  const worlds = join(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      only: scenarioId,
      engine: 'both',
      seed: 1,
      packRoot: worlds,
      expectFile: join(worlds, 'sim-world-expect.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map(({ engine, actual, verdict }) => ({ engine, actual, verdict })).sort(
      (a, b) => a.engine.localeCompare(b.engine),
    ), JSON.stringify(out.rows)).toEqual([
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 40_000); // Two CLI subprocesses, each bounded by the scenario timeout.
