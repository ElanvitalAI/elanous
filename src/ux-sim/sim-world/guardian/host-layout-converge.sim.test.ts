import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('HOST-LAYOUT-CONVERGE-RUN records post-merge move and deletion lists and rejects unsafe evidence', async () => {
  const cell = 'HOST-LAYOUT-CONVERGE-RUN';
  const stateRoot = mkdtempSync(join(tmpdir(), 'host-layout-converge-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'guardian', only: cell, stateRoot, runId: 'host-layout-converge',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'pull-request-merged' ||
        event.kind === 'layout-converge-receipt').map(event => event.kind)).toEqual([
        'pull-request-merged', 'layout-converge-receipt', 'layout-converge-receipt',
      ]);
      expect(events.filter(event => event.kind === 'done-when')).toMatchObject([{
        data: {
          cell, synthetic: true, pass: true, unsafeDeletionCount: 0,
          receipts: [
            {
              host: 'sim-1-1',
              moved: [{ from: 'legacy/config-mirror', to: 'archive/config-mirror' }],
              deleted: [{ path: 'archive/old-version', recovery: 'reinstallable' }],
            },
            { host: 'sim-1-2', moved: [], deleted: [] },
          ],
        },
      }]);
      expect(events.filter(event => event.kind === 'negative-control').map(event => event.data)).toMatchObject([
        { case: 'premature', pass: false, prematureHosts: ['sim-1-1'], missingHosts: ['sim-1-1'] },
        { case: 'missing', pass: false, missingHosts: ['sim-1-2'] },
        { case: 'unsafe', pass: false, unsafeDeletionCount: 2 },
        { case: 'unexpected', pass: false, unexpectedHosts: ['sim-1-outside-roster'] },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
