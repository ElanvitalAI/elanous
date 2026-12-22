import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('FAIL-STRUCT-0CC46467BCE1C4E24B0E-28 prevents false Main status stale on moved green tips while alerting when overdue', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fail-struct-main-status-stale-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops',
      only: 'FAIL-STRUCT-0CC46467BCE1C4E24B0E-28',
      stateRoot,
      runId: 'fail-struct-0cc46467bce1c4e24b0e-28',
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
      expect(events.filter(e => e.kind === 'moved-green-t1')).toMatchObject([
        { data: { active: [], submits: 0 } },
      ]);
      expect(events.filter(e => e.kind === 'healed-t5')).toMatchObject([
        { data: { epStatus: 'closed' } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
