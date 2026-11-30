// SIM-AT-LAND-NOT-RAIL — runs SUP-SIM-AT-LAND-NOT-RAIL through the real sim-world kernel runner
// (runSimWorlds: seeds 1–5 × legacy/graph · real expect/supervisors.json binding · persisted summary.json,
// verdict.json, and events.jsonl per run).
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './sim-at-land.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

test('SUP-SIM-AT-LAND-NOT-RAIL · real sim-world runner seeds 1–5 × legacy/graph green', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-SIM-AT-LAND-NOT-RAIL']);
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries['supervisors/SUP-SIM-AT-LAND-NOT-RAIL']?.expect).toBe('green');

  const root = mkdtempSync(join(tmpdir(), 'sim-world-sim-at-land-'));
  try {
    const observed: string[] = [];
    for (const seed of SEEDS) {
      const runId = `sim-at-land-s${seed}`;
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: 'SUP-SIM-AT-LAND-NOT-RAIL',
        stateRoot: root,
        runId,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.ok).toBe(true);
      expect(existsSync(result.summaryPath)).toBe(true);
      const persisted = JSON.parse(readFileSync(result.summaryPath, 'utf8')) as {
        runId: string;
        ok: boolean;
        scenarios: Array<{ scenario: string; engine: string; expected: string | null; actual: string; verdict: string; dir: string }>;
      };
      expect(persisted.runId).toBe(runId);
      expect(persisted.ok).toBe(true);
      expect(persisted.scenarios.map((r) => [r.scenario, r.engine, r.expected, r.actual, r.verdict])).toEqual([
        ['SUP-SIM-AT-LAND-NOT-RAIL', 'legacy', 'green', 'pass', 'pass'],
        ['SUP-SIM-AT-LAND-NOT-RAIL', 'graph', 'green', 'pass', 'pass'],
      ]);
      for (const row of persisted.scenarios) {
        expect(existsSync(join(row.dir, 'verdict.json'))).toBe(true);
        const eventsPath = join(row.dir, 'events.jsonl');
        expect(existsSync(eventsPath)).toBe(true);
        const kinds = readFileSync(eventsPath, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => (JSON.parse(line) as { kind: string }).kind);
        expect(kinds).toContain('sim-at-land-not-rail');
        observed.push(`${row.engine}/${seed} ${row.expected}:${row.actual}:${row.verdict}`);
      }
    }
    expect(observed).toEqual([
      'legacy/1 green:pass:pass', 'graph/1 green:pass:pass',
      'legacy/2 green:pass:pass', 'graph/2 green:pass:pass',
      'legacy/3 green:pass:pass', 'graph/3 green:pass:pass',
      'legacy/4 green:pass:pass', 'graph/4 green:pass:pass',
      'legacy/5 green:pass:pass', 'graph/5 green:pass:pass',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
