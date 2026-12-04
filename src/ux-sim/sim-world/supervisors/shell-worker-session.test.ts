// SUP-SHELL-WORKER-SESSION — runs SHELL-WORKER-SESSION through the real sim-world kernel
// across seeds 1–5 × legacy+graph engines and verifies persisted summary.json and events.jsonl.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './shell-worker-session.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('SUP-SHELL-WORKER-SESSION sim-world', () => {
  test('scene list is literal and registered green in supervisors baseline', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-SHELL-WORKER-SESSION']);
    const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
    expect(table.entries['supervisors/SUP-SHELL-WORKER-SESSION']?.expect).toBe('green');
  });

  for (const seed of SEEDS) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary and events`, async () => {
      const root = mkdtempSync(join(tmpdir(), `shell-worker-session-s${seed}-`));
      try {
        const runId = `shell-worker-session-s${seed}`;
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: 'SUP-SHELL-WORKER-SESSION',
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
          ['SUP-SHELL-WORKER-SESSION', 'legacy', 'green', 'pass', 'pass'],
          ['SUP-SHELL-WORKER-SESSION', 'graph', 'green', 'pass', 'pass'],
        ]);
        for (const row of persisted.scenarios) {
          const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8');
          const event = events.split('\n').filter(Boolean).map((line) => JSON.parse(line))
            .find((entry) => entry.kind === 'shell-worker-session');
          expect(event).toMatchObject({
            kind: 'shell-worker-session',
            data: { sameTabOnBg: true, noticesCount: 1, stateTransitions: ['working->done'] },
          });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
