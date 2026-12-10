import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SPOT-RECLAIM-TIME-ACTUAL persists t separately from seenAt and avoids false 16:48 hold', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-reclaim-time-actual-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'guardian',
      only: 'SPOT-RECLAIM-TIME-ACTUAL',
      stateRoot,
      runId: 'spot-reclaim-time-actual',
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
      expect(events.filter(e => e.kind === 'actual.watch')).toMatchObject([{
        data: {
          cell: 'SPOT-WATCH-RECLAIM-TIME-2',
          preemptions: [
            { host: 'spot-a', t: '2026-12-08T13:17:00.000Z', seenAt: '2026-12-08T16:30:00.000Z', timeSource: 'cloud' },
            { host: 'spot-b', t: '2026-12-08T13:17:00.000Z', seenAt: '2026-12-08T16:30:00.000Z', timeSource: 'cloud' },
          ],
          holdAtOfferCheck: null,
          usableOfferIds: ['aws-spot-r8g-2xl-c', 'aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-b', 'aws-od-r8g-2xl-b'],
        },
      }]);
      expect(events.filter(e => e.kind === 'actual.fallback')).toMatchObject([{
        data: {
          cell: 'SPOT-WATCH-RECLAIM-TIME-2',
          preemptions: [
            { host: 'spot-c', t: '2026-12-08T16:30:00.000Z', seenAt: '2026-12-08T16:30:00.000Z', source: 'seen' },
            { host: 'spot-d', t: '2026-12-08T16:30:00.000Z', seenAt: '2026-12-08T16:30:00.000Z', source: 'seen' },
          ],
          holdAtOfferCheck: 'mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z',
        },
      }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
