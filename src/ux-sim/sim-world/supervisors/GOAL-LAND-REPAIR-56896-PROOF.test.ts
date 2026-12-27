import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('spot repair proof rejects stale, red and conflicting receipts before landing once', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-56896-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: 'GOAL-LAND-REPAIR-56896-PROOF', expectBaseFile: null, isolate: 'inline', stateRoot, runId: 'land-56896' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['GOAL-LAND-REPAIR-56896-PROOF', 'pass', null],
    ]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.kind === 'land.repair.56896')).toMatchObject([
      { data: { stale: 'stale-head', red: 'baseline-failing-focused', conflict: 'merge-conflict', merges: 1, violations: [] } },
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
