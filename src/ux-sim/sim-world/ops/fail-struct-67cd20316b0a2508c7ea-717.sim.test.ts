import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('FAIL-STRUCT-67CD20316B0A2508C7EA-717: stage-meter respects goal_deadline_min in director-catch staleness check', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fail-struct-stage-meter-stale-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops',
      only: 'FAIL-STRUCT-67CD20316B0A2508C7EA-717',
      stateRoot,
      runId: 'fail-struct-67cd20316b0a2508c7ea-717',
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
      expect(events.filter(e => e.kind === 'check-11m')).toMatchObject([
        { data: { active: [] } },
      ]);
      expect(events.filter(e => e.kind === 'check-31m')).toMatchObject([
        { data: { active: ['Organ tick stale:stage-meter/last-tick.json'] } },
      ]);
      expect(events.filter(e => e.kind === 'check-32m-refreshed')).toMatchObject([
        { data: { active: [] } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
