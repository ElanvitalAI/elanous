import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ops/OFFICE-JEA-ENDPOINT-ONBOARD-CARD passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'office-jea-onboard-sim-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops',
      only: 'OFFICE-JEA-ENDPOINT-ONBOARD-CARD',
      stateRoot,
      runId: 'office-jea-endpoint-onboard-card',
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
      expect(events.filter(e => e.kind === 'office.jea-onboard.verified')).toMatchObject([{
        data: {
          cell: 'OFFICE-JEA-ENDPOINT-ONBOARD-CARD',
          initialUnregistered: 2,
          verifiedUsable: 3,
          extraRefused: 1,
          insecureRefused: 2,
        },
      }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
