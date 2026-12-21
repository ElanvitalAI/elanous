import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('fleet pack observes batch selections and the provider rejection on both engines', async () => {
  const only = 'CHILD-HARNESS-ELN-MODEL-ARGV-PACK';
  const stateRoot = mkdtempSync(join(tmpdir(), 'fleet-model-pack-'));
  try {
    const result = await runSimWorlds({
      worldId: 'fleet', seed: 1, only, engine: 'both', stateRoot, runId: only,
      isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios.map(row => row.verdict), JSON.stringify(result.scenarios)).toEqual(['pass', 'pass']);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line));
      const launches = events.filter(e => e.kind === 'fleet.child-model').map(e => e.data);
      expect(launches.map(l => l.route)).toEqual(['unnamed', 'named', 'relay']);
      expect(new Set(launches.map(l => l.selected)).size).toBe(3);
      for (const launch of launches) {
        expect(launch.starts).toEqual([{ model: launch.selected, command: ['agent', '--json'], rootFlags: [] }]);
      }
      expect(events.find(e => e.kind === 'child-harness.synthetic-provider-rejection')?.data)
        .toMatchObject({ status: 400, end: { state: 'budget' } });
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
