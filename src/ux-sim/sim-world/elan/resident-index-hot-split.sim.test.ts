import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseElanResident as compatibilityParser } from '../../../kit/elan-resident/index.js';
import { parseElanResident } from '../../../kit/elan-resident/spec.js';
import { runSimWorlds } from '../kernel.js';
import { CELL, INDEX } from './resident-index-hot-split.js';

test('the resident split records exactly one lower measurement after seven days in both engines', async () => {
  expect(compatibilityParser).toBe(parseElanResident);
  const stateRoot = mkdtempSync(join(tmpdir(), 'resident-index-split-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'elan', only: CELL, stateRoot, runId: 'resident-index-split', engine: 'both',
      seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const measured = events.filter(event => event.kind === 'feature-overlap.hot-split.measured');
      expect(measured).toHaveLength(1);
      expect(measured[0].data).toMatchObject({ cell: CELL, file: INDEX, before: 5.59, after: 1.09, decreased: true });
      expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
        { data: { cell: CELL, synthetic: true, pass: true } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
