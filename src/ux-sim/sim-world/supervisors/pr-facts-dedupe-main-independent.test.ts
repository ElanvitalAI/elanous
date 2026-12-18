import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR facts survive main changes and supersede once on a new head (E1)', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'pr-facts-replay-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'PR-FACTS-DEDUPE-MAIN-INDEPENDENT-1',
      stateRoot, runId: 'pr-facts-replay', seed: 1, engine: 'both',
      expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const snapshots = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).filter(event => event.kind === 'pr-facts.queue');
      const original = [['a'.repeat(40), 'c'.repeat(40), 'queued']];
      const replaced = [['a'.repeat(40), 'c'.repeat(40), 'cancelled'], ['b'.repeat(40), 'e'.repeat(40), 'queued']];
      expect(snapshots.map(event => event.data.jobs)).toEqual([original, original, original, replaced, replaced]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
