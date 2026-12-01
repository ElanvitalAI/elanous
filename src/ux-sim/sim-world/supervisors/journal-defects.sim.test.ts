// SUPERVISOR-JOURNAL-DEFECTS-E4 (0.4.3 P2 · #40491 follow-up E4 verifier):
// Verifies all four designated supervisors sim-world scenes (SUP-JD-PARK · SUP-JD-DEFUNCT ·
// SUP-JD-CELL-CAP · SUP-JD-SILENCE) across seeds 1..5 × both engines (legacy + graph) via the
// real `runSimWorlds` kernel, checks their independent literal `expect: "green"` entries in
// `src/ux-sim/worlds/expect/supervisors.json`, and exercises both required failure paths
// (expectation mismatch / non-zero rc recording runId·seed·rc, and new regression vs main baseline).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { classifySimWorldOutcome, judgeSimWorldScenario } from '../expect.js';
import { runSimWorlds } from '../kernel.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TARGET_SCENES = [
  'SUP-JD-PARK',
  'SUP-JD-DEFUNCT',
  'SUP-JD-CELL-CAP',
  'SUP-JD-SILENCE',
] as const;
const SEEDS = [1, 2, 3, 4, 5] as const;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempStateRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function diffNewRegressions(
  mainRegressions: readonly string[],
  headRegressions: readonly string[],
): { readonly ok: boolean; readonly newRegressions: readonly string[] } {
  const baseline = new Set(mainRegressions);
  const added = headRegressions.filter((id) => !baseline.has(id));
  return { ok: added.length === 0, newRegressions: added };
}

describe('SUPERVISOR-JOURNAL-DEFECTS-E4 sim-world verifier', () => {
  test('all 4 designated scenes carry independent literal green expectations in expect/supervisors.json', () => {
    const raw = JSON.parse(
      readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors.json'), 'utf8'),
    ) as { entries: Record<string, { expect?: string; greenSince?: string; reason?: string }> };
    for (const id of TARGET_SCENES) {
      const row = raw.entries[`supervisors/${id}`];
      expect(row).toBeDefined();
      expect(row?.expect).toBe('green');
      expect(row?.greenSince).toContain('SUPERVISOR-JOURNAL-DEFECTS');
    }
  });

  for (const sceneId of TARGET_SCENES) {
    test(`${sceneId} passes via real runSimWorlds kernel across seeds 1..5 (legacy + graph · rc=0 · regression=0)`, async () => {
      const stateRoot = makeTempStateRoot(`sup-jd-e4-${sceneId.toLowerCase()}-`);
      const receipts: Array<{ runId: string; seed: number; rc: number; pass: number; regression: number }> = [];

      for (const seed of SEEDS) {
        const runId = `jd-e4-${sceneId.toLowerCase()}-seed-${seed}`;
        const summary = await runSimWorlds({
          worldId: 'supervisors',
          stateRoot,
          runId,
          seed,
          engine: 'both',
          only: sceneId,
          expectBaseFile: null,
          isolate: 'inline',
        });
        const rc = summary.ok ? 0 : 1;
        receipts.push({
          runId: summary.runId,
          seed: summary.seed,
          rc,
          pass: summary.counts.pass,
          regression: summary.counts.regression,
        });
        expect(existsSync(summary.summaryPath)).toBe(true);
        expect(summary.ok).toBe(true);
        expect(summary.counts.pass).toBe(2);
        expect(summary.counts.regression).toBe(0);
        expect(summary.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`)).toEqual([
          `${sceneId}@legacy:pass`,
          `${sceneId}@graph:pass`,
        ]);
      }

      expect(receipts).toEqual(
        SEEDS.map((seed) => ({
          runId: `jd-e4-${sceneId.toLowerCase()}-seed-${seed}`,
          seed,
          rc: 0,
          pass: 2,
          regression: 0,
        })),
      );
    });
  }

  test('required failure paths: expectation mismatch / unmatched scene fails closed with runId·seed·rc, and new all-seed-1 regression is rejected', async () => {
    // Failure path 1a: expectation mismatch on a green SUP-JD scene classifies as regression (rc=1).
    const classified = classifySimWorldOutcome({
      ok: false,
      reason: 'not-parked',
      diff: 'seed 1: stuck target tried 6× in 6 ticks (want 3)',
    });
    expect(classified.actual).toBe('fail');
    const verdict = judgeSimWorldScenario({
      expected: 'green',
      actual: classified.actual,
      previouslyGreen: true,
      promote: false,
      redReason: null,
      observedReason: classified.reason,
    });
    expect(verdict).toBe('regression');

    // Failure path 1b: unmatched --only scene fails closed through runSimWorlds (ok=false -> rc=1) with runId·seed recorded.
    const stateRoot = makeTempStateRoot('sup-jd-e4-failpath-');
    const badRun = await runSimWorlds({
      worldId: 'supervisors',
      stateRoot,
      runId: 'jd-e4-failpath-seed-1',
      seed: 1,
      engine: 'both',
      only: 'SUP-JD-NONEXISTENT',
      expectBaseFile: null,
      isolate: 'inline',
    });
    const badReceipt = { runId: badRun.runId, seed: badRun.seed, rc: badRun.ok ? 0 : 1 };
    expect(badReceipt).toEqual({ runId: 'jd-e4-failpath-seed-1', seed: 1, rc: 1 });
    expect(badRun.events.some((ev) => ev.kind === 'only-matched-nothing')).toBe(true);

    // Failure path 2: all --seed 1 comparison against main baseline accepts 0 new regressions and rejects any newly added regression.
    const mainBaseline = ['supervisors/PREEXISTING-A', 'ta/PREEXISTING-B'];
    expect(diffNewRegressions(mainBaseline, ['supervisors/PREEXISTING-A', 'ta/PREEXISTING-B'])).toEqual({
      ok: true,
      newRegressions: [],
    });
    expect(
      diffNewRegressions(mainBaseline, ['supervisors/PREEXISTING-A', 'ta/PREEXISTING-B', 'supervisors/SUP-JD-PARK']),
    ).toEqual({
      ok: false,
      newRegressions: ['supervisors/SUP-JD-PARK'],
    });
  });
});
