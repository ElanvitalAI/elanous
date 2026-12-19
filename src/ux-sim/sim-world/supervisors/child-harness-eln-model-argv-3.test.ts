import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadModelArgvSeeds } from '../fleet/child-harness-eln-model-argv.js';
import { runSimWorlds } from '../kernel.js';

test('both engines persist fleet model evidence and terminal states across restart', async () => {
  const only = 'GOAL-CHILD-HARNESS-ELN-MODEL-ARGV-3-PROOF';
  const stateRoot = mkdtempSync(join(tmpdir(), 'model-argv-evidence-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only, engine: 'both', seed: 1, runId: only, stateRoot,
      isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.expected, row.actual, row.verdict]),
      JSON.stringify(result.scenarios)).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass'],
      [only, 'graph', 'green', 'pass', 'pass'],
    ]);
    const cases = loadModelArgvSeeds();
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { kind: string; data: Record<string, unknown> });
      const recorded = (kind: string) => events.filter(event => event.kind === kind).map(event => event.data);
      expect(recorded('fleet.model-argv.evidence')).toEqual([{
        key: 'fleet/CHILD-HARNESS-ELN-MODEL-ARGV', expected: 'green', actual: 'pass', reason: expect.any(String),
      }]);
      expect(recorded('child-harness.starts')).toMatchObject([{
        starts: cases.slice(0, 2).map(seed => ({ model: seed.expectedEnv })),
      }]);
      expect(recorded('child-harness.provider-rejection')).toHaveLength(1);
      expect(recorded('child-harness.synthetic-provider-rejection').map(event => event.status))
        .toEqual([cases[2]!.expectedStatus, 401, 429]);
      expect(recorded('child.exit')).toHaveLength(2);
      expect(recorded('registry.reopened').map(event => event.states)).toEqual([['failed'], ['failed', 'failed']]);
    }
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
