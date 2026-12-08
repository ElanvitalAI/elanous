import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered ELS core hot-split scene records a measured decrease in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'core-hot-split-'));
  const cell = 'HOT-FILE-SPLIT-CORE-EBB0DC';
  try {
    const summary = await runSimWorlds({
      worldId: 'els', only: cell, stateRoot, runId: 'core-hot-split', engine: 'both',
      seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'feature-overlap.hot-split.measured')).toMatchObject([
        { data: { cell, before: 14.99, after: 2.81, decreased: true } },
      ]);
      expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
        { data: { cell, pass: true, synthetic: true } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
