import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('runtime match proof runs on both engines with synthetic doctor events', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'doctor-runtime-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', only: 'GOAL-DOCTOR-REMEDY-CLI-RUNTIME-MATCH-PROOF',
      stateRoot, runId: 'runtime-proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'doctor.remedy').map(event => [event.data.exit, event.data.part, event.data.code])).toEqual([
        [0, 'win64', undefined], [1, undefined, 'REPAIR_PART_NOT_LISTED'],
      ]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
