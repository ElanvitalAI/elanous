import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('a chart block is drawn as a chart in the terminal, with its edges', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chart-in-terminal-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'els', only: 'CHART-DRAWN-IN-THE-TERMINAL', stateRoot, runId: 'chart-in-terminal', engine: 'both',
      seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    const failed = summary.scenarios.flatMap(row => row.verdict === 'pass' ? []
      : [readFileSync(join(row.dir, 'events.jsonl'), 'utf8')]);
    expect(failed).toEqual([]);
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
