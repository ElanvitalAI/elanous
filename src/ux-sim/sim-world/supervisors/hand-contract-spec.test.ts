// SUP-HAND-CONTRACT-SPEC — runs HAND-CONTRACT-SPEC through the real sim-world kernel across
// seeds 1–5 × legacy+graph engines and verifies persisted summary.json and events.jsonl.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './hand-contract-spec.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('SUP-HAND-CONTRACT-SPEC sim-world', () => {
  test('scene list is literal and registered green in supervisors baseline', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-HAND-CONTRACT-SPEC']);
    const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
    expect(table.entries['supervisors/SUP-HAND-CONTRACT-SPEC']?.expect).toBe('green');
  });

  for (const seed of SEEDS) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary and events`, async () => {
      const root = mkdtempSync(join(tmpdir(), `hand-contract-spec-s${seed}-`));
      try {
        const runId = `hand-contract-spec-s${seed}`;
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: 'SUP-HAND-CONTRACT-SPEC',
          stateRoot: root,
          runId,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.counts.pass).toBe(2);
        expect(result.counts.regression).toBe(0);
        expect(result.counts['contract-violation']).toBe(0);
        expect(existsSync(result.summaryPath)).toBe(true);
        const persisted = JSON.parse(readFileSync(result.summaryPath, 'utf8')) as {
          runId: string;
          ok: boolean;
          scenarios: Array<{ scenario: string; engine: string; expected: string | null; actual: string; verdict: string; dir: string }>;
        };
        expect(persisted.runId).toBe(runId);
        expect(persisted.ok).toBe(true);
        expect(persisted.scenarios.map((r) => [r.scenario, r.engine, r.expected, r.actual, r.verdict])).toEqual([
          ['SUP-HAND-CONTRACT-SPEC', 'legacy', 'green', 'pass', 'pass'],
          ['SUP-HAND-CONTRACT-SPEC', 'graph', 'green', 'pass', 'pass'],
        ]);
        for (const row of persisted.scenarios) {
          const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8');
          expect(events).toContain('hand-contract-spec');
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
