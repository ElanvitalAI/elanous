import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered attach-app hot-split scene records a measured decrease in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'attach-app-hot-split-'));
  const cell = 'HOT-FILE-SPLIT-ATTACH-APP-4A3AB0';
  try {
    const summary = await runSimWorlds({
      worldId: 'els', only: cell, stateRoot, runId: 'attach-app-hot-split', engine: 'both',
      seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'feature-overlap.hot-split.measured')).toMatchObject([
        { data: { cell, before: 10.99, after: 3.66, decreased: true } },
      ]);
      expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
        { data: { cell, pass: true, synthetic: true } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
