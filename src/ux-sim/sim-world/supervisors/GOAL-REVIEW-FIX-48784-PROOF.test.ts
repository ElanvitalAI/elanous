import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('train intake excludes stale reservations on handoff and restart, then admits the repaired heads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-reboard-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'hands', only: 'TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF', engine: 'graph', seed: 1,
      stateRoot: root, runId: 'train-reboard-proof', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    const [row] = result.scenarios;
    expect(row.actual).toBe('pass');
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const stale = 'c0446946fabb3e580fb81405866cb8d8ae22709e';
    const refusals = [
      { pr: 48344, why: `culprit @${stale}` },
      { pr: 48347, why: `dropped @${stale}` },
    ];
    expect(events.filter(e => e.kind === 'train' && e.data.event === 'train.intake-skip').map(e => e.data.skipped))
      .toEqual([refusals, refusals]);
    expect(events.filter(e => e.kind === 'train' && e.data.event === 'train.take').map(e => e.data.prs))
      .toEqual([[48346], [48346], [48344, 48346, 48347]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
