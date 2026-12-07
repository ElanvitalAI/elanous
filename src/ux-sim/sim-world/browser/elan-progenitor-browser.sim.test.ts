import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('browser demand survives warmup and idle cooling removes the profile', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'browser-progenitor-world-'));
  const cell = 'ELAN-PROGENITOR-BROWSER';
  try {
    const result = await runSimWorlds({
      worldId: 'browser', only: cell, engine: 'both', seed: 1,
      runId: 'browser-progenitor', stateRoot, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
        { data: { cell, synthetic: true, pass: true, waited: true, residue: 0 } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
