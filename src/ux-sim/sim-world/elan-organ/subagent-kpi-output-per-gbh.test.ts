import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SUBAGENT-KPI-OUTPUT-PER-GBH', async () => {
  const root = mkdtempSync(join(tmpdir(), 'output-per-gbh-'));
  try {
    const result = await runSimWorlds({
      worldId: 'elan-organ',
      only: 'GOAL-SUBAGENT-KPI-OUTPUT-PER-GBH-PROOF',
      engine: 'both',
      seed: 1,
      runId: 'output-per-gbh',
      stateRoot: root,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
