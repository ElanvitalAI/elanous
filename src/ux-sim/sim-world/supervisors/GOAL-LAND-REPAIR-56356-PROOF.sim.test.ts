import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-LAND-REPAIR-56356-PROOF passes on legacy and graph engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-56356-proof-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-56356-PROOF',
      stateRoot: root,
      runId: 'proof',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    for (const row of summary.scenarios) if (row.verdict !== 'pass') console.error(JSON.stringify(row));
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'land-repair-56356')).toMatchObject([
        {
          data: {
            pr: 56356,
            repairedLanded: true,
            landCalls: 1,
          },
        },
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180000);
