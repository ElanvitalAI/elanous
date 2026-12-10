import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SPOT-RECLAIM-TIME-REPRO records delayed reclaim stamping 16:30 and blocking 16:48 spot offers', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-reclaim-time-repro-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'guardian',
      only: 'SPOT-RECLAIM-TIME-REPRO',
      stateRoot,
      runId: 'spot-reclaim-time-repro',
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
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'repro.watch')).toMatchObject([{
        data: {
          cell: 'SPOT-WATCH-RECLAIM-TIME-1',
          reclaimedAt: '2026-12-08T13:17:00.000Z',
          observedAt: '2026-12-08T16:30:00.000Z',
          gone: ['spot-a', 'spot-b'],
          preemptionPairs: [
            ['spot-a', '2026-12-08T16:30:00.000Z'],
            ['spot-b', '2026-12-08T16:30:00.000Z'],
          ],
        },
      }]);
      expect(events.filter(e => e.kind === 'repro.hold')).toMatchObject([{
        data: {
          cell: 'SPOT-WATCH-RECLAIM-TIME-1',
          offerCheckAt: '2026-12-08T16:48:00.000Z',
          hold: 'mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z',
          usableMarkets: ['on-demand'],
          skippedCount: 5,
        },
      }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
