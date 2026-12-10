import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('RAIL-HOSTS-FROM-WORLD-FACTS-2 done-when', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-rail-cron-`);
  try {
    const result = await runSimWorlds({
      worldId: 'ops', only: 'RAIL-HOSTS-FROM-WORLD-FACTS-2', seed: 1, engine: 'legacy',
      stateRoot: root, runId: 'rail-cron-rc9', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['RAIL-HOSTS-FROM-WORLD-FACTS-2', 'pass'],
    ]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { kind: string; data: Record<string, unknown> });
    expect(events.find(e => e.kind === 'cron.result')?.data).toMatchObject({
      status: 'failed',
      path: ['run', 'failed'],
      stamped: false,
    });
    expect(events.find(e => e.kind === 'rail.partial-pin-eligibility')?.data).toMatchObject({
      rcMacWorkers: 0,
      rcIneligibleHq: 0,
      rcLinuxHq: 0,
      prevAfterMacWorkers: false,
      desiredAfterLinuxHq: '2'.repeat(40),
      prevAfterLinuxHq: '1'.repeat(40),
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
