import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('spent-budget throughput isolates two and zero lands from another repository', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'pulse-lands-test-'));
  try {
    const summary = await runSimWorlds({ worldId: 'ops', only: 'MAIN-RED-PULSE-MEASURE-LANDS-COUNT', stateRoot,
      runId: 'pulse-lands', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'pulse.lands.isolation')).toMatchObject([{ data: {
        other: { rows: 1, lands: 24, slowCalls: 0, unmeasured: expect.arrayContaining(['hands(over budget)']) },
        actual: { rows: 1, lands: 2, slowCalls: 0, unmeasured: expect.arrayContaining(['hands(over budget)']) },
        zero: { rows: 1, lands: 0, slowCalls: 0, unmeasured: expect.arrayContaining(['hands(over budget)']) },
      } }]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
