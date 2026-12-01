// SUP-TC-SUPER-AGENT — verifies tc-super-agent pure-YAML plugin, shadow agreement board,
// and real sim-world kernel execution across seeds 1–5 × legacy+graph engines.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateShadowAgreement } from '../../../loop-agent/v3/shadow-agreement.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './tc-super-agent.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('SUP-TC-SUPER-AGENT sim-world', () => {
  test('scene list is literal and registered green in supervisors baseline', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-TC-SUPER-AGENT']);
    const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
    expect(table.entries['supervisors/SUP-TC-SUPER-AGENT']?.expect).toBe('green');
  });

  test('shadow agreement evaluator excludes DSP assignment rows and fails closed below threshold', () => {
    const records = [
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `r-${i}`,
        category: i % 3 === 0 ? 'tech' : i % 3 === 1 ? 'landing' : 'repair',
        actualDecision: 'ok',
        shadowDecision: i < 25 ? 'ok' : 'diff',
      })),
      { id: 'a-1', category: 'assign', actualDecision: 'hint', shadowDecision: 'other', attributedOwner: 'DSP' },
    ];
    const low = evaluateShadowAgreement(records, {
      inScopeCategories: ['tech', 'landing', 'repair'],
      outOfScopeOwnerByCategory: { assign: 'DSP' },
      minSamples: 30,
      goLiveThreshold: 0.9,
    });
    expect(low.inScopeTotal).toBe(30);
    expect(low.matched).toBe(25);
    expect(low.excludedByOwner).toEqual({ DSP: 1 });
    expect(low.goLiveEligible).toBe(false);
  });

  for (const seed of SEEDS) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary and events`, async () => {
      const root = mkdtempSync(join(tmpdir(), `tc-super-agent-s${seed}-`));
      try {
        const runId = `tc-super-agent-s${seed}`;
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: 'SUP-TC-SUPER-AGENT',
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
          ['SUP-TC-SUPER-AGENT', 'legacy', 'green', 'pass', 'pass'],
          ['SUP-TC-SUPER-AGENT', 'graph', 'green', 'pass', 'pass'],
        ]);
        for (const row of persisted.scenarios) {
          const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8');
          expect(events).toContain('tc-super-agent');
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
