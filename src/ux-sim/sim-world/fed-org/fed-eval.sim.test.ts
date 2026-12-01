// FED-EVAL-CMD-E4 (0.4.7 P2) — verifies fed-org scenarios FED-EVAL-SCORE and FED-EVAL-MISSING across seeds 1..5
// via the real `runSimWorlds` kernel on both legacy and graph engines (LLM 0).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TARGET_SCENES = ['FED-EVAL-SCORE', 'FED-EVAL-MISSING'] as const;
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

describe('FED-EVAL-CMD-E4 (fed-org scenes FED-EVAL-SCORE · FED-EVAL-MISSING)', () => {
  test('both scenes carry independent literal green expectations in expect/fed-org.json', () => {
    const raw = JSON.parse(
      readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/fed-org.json'), 'utf8'),
    ) as { entries: Record<string, { expect?: string; greenSince?: string; reason?: string }> };
    for (const id of TARGET_SCENES) {
      const row = raw.entries[`fed-org/${id}`];
      expect(row).toBeDefined();
      expect(row?.expect).toBe('green');
      expect(row?.greenSince).toContain('FED-EVAL-CMD-E4');
    }
  });

  for (const sceneId of TARGET_SCENES) {
    test(`${sceneId} passes via real runSimWorlds kernel across seeds 1..5 (legacy + graph · rc=0 · regression=0)`, async () => {
      const stateRoot = makeTempStateRoot(`fed-eval-e4-${sceneId.toLowerCase()}-`);
      for (const seed of SEEDS) {
        const runId = `fed-eval-e4-${sceneId.toLowerCase()}-seed-${seed}`;
        const summary = await runSimWorlds({
          worldId: 'fed-org',
          stateRoot,
          runId,
          seed,
          engine: 'both',
          only: sceneId,
          expectBaseFile: null,
          isolate: 'inline',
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
    });
  }
});
