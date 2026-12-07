import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('both SimKit engines record the LLM split and seven-day measurement', async () => {
  const cell = 'HOT-FILE-SPLIT-LLM-9D1147';
  const stateRoot = mkdtempSync(join(tmpdir(), 'llm-hot-split-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'llm-route', only: cell, stateRoot, runId: 'llm-hot-split',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'feature-overlap.hot-split.measured')).toMatchObject([
        { data: { cell, file: 'src/llm.ts', before: 22.65, after: 2.4, decreased: true } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
