import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ops records the successor lease and preserves the waiting car on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'ops-train-serve-fence-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops',
      only: 'TRAIN-SERVE-FENCE',
      stateRoot,
      runId: 'train-serve-fence',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'train.serve-fence')).toMatchObject([{
        data: {
          started: [1],
          finished: [1],
          queue: '2|waiting\n',
          denial: { event: 'train.serve-fenced', run: false, holder: 'successor', generation: 2, reason: 'not-holder' },
        },
      }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000); // Same cold discovery budget as the supervisors scene in train/serve-fence.test.ts.
