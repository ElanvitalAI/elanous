import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('both host refusal replays run through the registered supervisor scenes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61696-'));
  try {
    for (const id of ['HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12281430-10547047-2612282206', 'GOAL-LAND-REPAIR-61696-PROOF']) {
      const result = await runSimWorlds({ stateRoot: join(root, id), runId: 'host-check', worldId: 'supervisors', only: id, seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.scenario, row.actual, row.verdict])).toEqual([[id, 'pass', 'pass']]);
      const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'host-check.replay')).toHaveLength(2);
      expect(events.filter(event => event.kind === 'real-worker.release-replay')).toHaveLength(1);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
