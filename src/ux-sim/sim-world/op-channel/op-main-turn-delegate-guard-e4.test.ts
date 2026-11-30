// OP-MAIN-TURN-DELEGATE-GUARD-E4 — real sim-world kernel runner E4 evidence for the three PR #40917
// op-channel scenarios (OP-QUEUE-LANES · OP-PLAN-LIMIT · OP-QUEUE-RESET) across seeds 1–5 × legacy/graph
// with real expect/op-channel.json binding and persisted summary.json / verdict.json / events.jsonl.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';

const SEEDS = [1, 2, 3, 4, 5] as const;
const SCENES = ['OP-QUEUE-LANES', 'OP-PLAN-LIMIT', 'OP-QUEUE-RESET'] as const;

test('OP-MAIN-TURN-DELEGATE-GUARD (#40917) op-channel scenes are registered green in the world baseline', () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  for (const id of SCENES) {
    expect(table.entries[`op-channel/${id}`]?.expect).toBe('green');
  }
});

for (const id of SCENES) {
  for (const seed of SEEDS) {
    test(`${id} · seed ${seed} × legacy/graph green with persisted summary + records`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-world-${id.toLowerCase()}-s${seed}-`));
      try {
        const runId = `op-delegate-guard-${id.toLowerCase()}-s${seed}`;
        const result = await runSimWorlds({
          worldId: 'op-channel',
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
        expect(persisted.scenarios.map((r) => [r.scenario, r.engine, r.expected, r.actual, r.verdict])).toEqual([
          [id, 'legacy', 'green', 'pass', 'pass'],
          [id, 'graph', 'green', 'pass', 'pass'],
        ]);
        for (const row of persisted.scenarios) {
          expect(existsSync(join(row.dir, 'verdict.json'))).toBe(true);
          expect(existsSync(join(row.dir, 'events.jsonl'))).toBe(true);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000); // 출처: graphs/policies/sim-at-land.yaml seed 1..5 × 2 engines (per-seed runner budget)
  }
}
