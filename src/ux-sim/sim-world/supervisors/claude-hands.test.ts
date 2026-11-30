// CLAUDE-SUBSCRIPTION-HANDS-E4 — runs CLAUDE-HANDS-PULL and CLAUDE-HANDS-FUEL through the real sim-world kernel
// runner (runSimWorlds: seeds 1–5 × legacy/graph · real expect/supervisors.json binding · persisted summary.json,
// verdict.json, and events.jsonl per run).
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './claude-hands.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['CLAUDE-HANDS-PULL', 'CLAUDE-HANDS-FUEL']);
});

for (const [id, expectedEvent] of [
  ['CLAUDE-HANDS-PULL', 'claude-hands-pull'],
  ['CLAUDE-HANDS-FUEL', 'claude-hands-fuel'],
] as const) {
  test(`${id} · real sim-world runner seeds 1–5 × legacy/graph green with persisted summary + events`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-world-${id.toLowerCase()}-`));
    try {
      const observed: string[] = [];
      for (const seed of SEEDS) {
        const runId = `claude-hands-${id.toLowerCase()}-s${seed}`;
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: id,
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
        expect(persisted.scenarios.map(r => [r.scenario, r.engine, r.expected, r.actual, r.verdict])).toEqual([
          [id, 'legacy', 'green', 'pass', 'pass'],
          [id, 'graph', 'green', 'pass', 'pass'],
        ]);
        for (const row of persisted.scenarios) {
          expect(existsSync(join(row.dir, 'verdict.json'))).toBe(true);
          const eventsPath = join(row.dir, 'events.jsonl');
          expect(existsSync(eventsPath)).toBe(true);
          const kinds = readFileSync(eventsPath, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(line => (JSON.parse(line) as { kind: string }).kind);
          expect(kinds).toContain(expectedEvent);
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
}

test('both Claude hand scenes are registered green in the real world baseline', () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  for (const { id } of simWorldScenarios) {
    expect(table.entries[`supervisors/${id}`]?.expect).toBe('green');
  }
});
