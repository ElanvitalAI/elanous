// SIM-WORLD supervisors test for LOOP-AGENT-SCALE-OUT:
// Verifies SUP-LOOP-SCALE-OUT passes across seeds 1..5 on both engines (legacy & graph) with 0 regressions.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './loop-scale-out.js';

const REPO = resolve(import.meta.dir, '../../../..');
const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('LOOP-AGENT-SCALE-OUT sim-world verification (seeds 1..5 x both engines)', () => {
  test('SUP-LOOP-SCALE-OUT passes seeds 1..5 on legacy and graph with 0 regressions and records all required invariants', async () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-LOOP-SCALE-OUT']);
    const expectFile = join(REPO, 'src/ux-sim/worlds/sim-world-expect.json');
    const table = readSimWorldExpectTable(expectFile);
    expect(table.entries['supervisors/SUP-LOOP-SCALE-OUT']?.expect).toBe('green');

    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-world-scale-out-'));
    tmpDirs.push(stateRoot);
    const packsDir = join(REPO, 'src/ux-sim/worlds');

    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: 'SUP-LOOP-SCALE-OUT',
        expectBaseFile: null,
        runId: `scale-out-s${seed}`,
        stateRoot,
        packRoot: packsDir,
        expectFile,
        isolate: 'inline',
      });
      const failed = summary.scenarios.filter((s) => s.verdict !== 'pass');
      expect(summary.ok, JSON.stringify({ events: summary.events, failed })).toBe(true);
      expect(summary.counts.pass).toBe(2); // legacy + graph
      expect(summary.counts.regression).toBe(0);
      expect(summary.counts['infra-error']).toBe(0);
      expect(existsSync(summary.summaryPath)).toBe(true);

      for (const row of summary.scenarios) {
        expect([row.scenario, row.expected, row.verdict]).toEqual(['SUP-LOOP-SCALE-OUT', 'green', 'pass']);
        const eventsPath = join(row.dir, 'events.jsonl');
        expect(existsSync(eventsPath)).toBe(true);
        const lines = readFileSync(eventsPath, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as { kind: string; data?: Record<string, unknown> });
        const summaryEv = lines.find((e) => e.kind === 'loop-scale-out:summary');
        expect(summaryEv?.data).toMatchObject({
          ok: true,
          actual: {
            completedTotal: 86,
            completedJudge: 60,
            completedE4: 20,
            completedSecurity: 6,
            queueAgeWithinTarget: true,
            peakParallelWithinCap: true,
            perHostWithinCap: true,
            elsTabParityOk: true,
            doubleSigns: 0,
            reassignedCount: 1,
            activeAfterDrain: 0,
            tabsAfterDrain: 0,
            scaledToZero: true,
            overBudgetSpawned: 0,
            budgetRefused: true,
            droppedShards: 0,
          },
        });
      }
    }
  }, 60_000); // 출처: LOOP-AGENT-SCALE-OUT doneCriterion (5 seeds x 2 engines)
});
