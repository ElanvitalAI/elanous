// LAND-STEWARD-LOOP-AGENT-E4 — 5-seed both-engine (legacy + graph) E4 sim/test-universe verification for
// LA3-EQUIV, LA3-REFUSE (graph pack), and J2 (judging pack) via the real sim-world kernel, plus required
// same-head receipt / focused exit 0 / refusal failure-path verification (independent literals).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { assessGreenTriageReadiness, isVerifiedSignable } from '../../../release-loop/green-triage.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACKS_DIR = join(REPO, 'src/ux-sim/worlds');
const EXPECT_FILE = join(PACKS_DIR, 'sim-world-expect.json');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeStateRoot(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `land-steward-e4-${label}-`));
  tempDirs.push(dir);
  return dir;
}

describe('LAND-STEWARD-LOOP-AGENT-E4 (LA3-EQUIV · LA3-REFUSE · judging/J2 · seeds 1..5 × both engines)', () => {
  test('baseline expect table registers graph/LA3-EQUIV, graph/LA3-REFUSE, and judging/J2 as green literals', () => {
    const table = readSimWorldExpectTable(EXPECT_FILE);
    expect(table.entries['graph/LA3-EQUIV']?.expect).toBe('green');
    expect(table.entries['graph/LA3-REFUSE']?.expect).toBe('green');
    expect(table.entries['judging/J2']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} — LA3-EQUIV, LA3-REFUSE, and judging/J2 pass on both legacy and graph engines with 0 regressions`, async () => {
      const stateRoot = makeStateRoot(`s${seed}`);
      const targets = [
        { worldId: 'graph' as const, only: 'LA3-EQUIV', key: 'graph/LA3-EQUIV' },
        { worldId: 'graph' as const, only: 'LA3-REFUSE', key: 'graph/LA3-REFUSE' },
        { worldId: 'judging' as const, only: 'J2', key: 'judging/J2' },
      ];

      for (const target of targets) {
        const runId = `la3-e4-${target.only.toLowerCase()}-s${seed}`;
        const summary = await runSimWorlds({
          worldId: target.worldId,
          seed,
          engine: 'both',
          only: target.only,
          expectBaseFile: null,
          runId,
          stateRoot,
          packRoot: PACKS_DIR,
          expectFile: EXPECT_FILE,
          isolate: 'inline',
        });

        expect(summary.ok).toBe(true);
        expect(summary.runId).toBe(runId);
        expect(summary.seed).toBe(seed);
        expect(summary.counts.pass).toBe(2);
        expect(summary.counts.regression).toBe(0);
        expect(summary.counts['infra-error']).toBe(0);
        expect(summary.scenarios.map((s) => `${s.world}/${s.scenario}@${s.engine}:${s.verdict}`)).toEqual([
          `${target.key}@legacy:pass`,
          `${target.key}@graph:pass`,
        ]);

        // Verify persisted summary receipt on disk matches independent literals.
        const persisted = JSON.parse(readFileSync(summary.summaryPath, 'utf8')) as {
          ok: boolean;
          runId: string;
          seed: number;
          counts: { pass: number; regression: number };
        };
        expect(persisted.ok).toBe(true);
        expect(persisted.runId).toBe(runId);
        expect(persisted.seed).toBe(seed);
        expect(persisted.counts.pass).toBe(2);
        expect(persisted.counts.regression).toBe(0);
      }

      // Required failure-path injection (LA3-REFUSE): verify refusal event recorded in graph engine log.
      const refuseLogPath = join(stateRoot, 'sim-world', `la3-e4-la3-refuse-s${seed}`, 'LA3-REFUSE@graph', 'events.jsonl');
      const refuseEvents = readFileSync(refuseLogPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { kind: string; data?: Record<string, unknown> });
      expect(refuseEvents.length).toBe(1);
    }, 60_000); // 출처: 내부 문서 `JUDGE-LOAD-REDUCTION` §0e — seed별 LA3-EQUIV·LA3-REFUSE·J2 양 엔진 실행 상한
  }

  test('same-head receipt & focused exit 0 gate passes normal receipt and rejects read-error, head-mismatch, and focused exit 1', () => {
    const head = '8c900be34967a1b2c3d4e5f60718293a4b5c6d7e';
    const receiptPath = 'PREGATE-GREEN/41098-8c900be34967-sim-host/receipt.json';

    const ok = assessGreenTriageReadiness({
      evidence: `pr:41098 HEAD ${head} focused exit=0`,
      receiptPath,
      probe: {
        state: 'parsed',
        expectedHead: head,
        receiptHead: head,
        grade: 'L1',
        focusedCount: 1,
        focusedExit: 0,
      },
    });
    expect(ok.readiness).toBe('verified-pass');
    expect(isVerifiedSignable(ok.readiness)).toBe(true);

    const readErr = assessGreenTriageReadiness({
      evidence: `pr:41098 HEAD ${head}`,
      receiptPath,
      probe: {
        state: 'read-error',
        expectedHead: head,
        error: 'ENOENT: injected missing receipt',
      },
    });
    expect(readErr.readiness).toBe('unverified');
    expect(isVerifiedSignable(readErr.readiness)).toBe(false);

    const headMismatch = assessGreenTriageReadiness({
      evidence: `pr:41098 HEAD ${head}`,
      receiptPath,
      probe: {
        state: 'parsed',
        expectedHead: head,
        receiptHead: '0000000000000000000000000000000000000000',
        grade: 'L1',
        focusedCount: 1,
        focusedExit: 0,
      },
    });
    expect(headMismatch.readiness).toBe('head-mismatch');
    expect(isVerifiedSignable(headMismatch.readiness)).toBe(false);

    const focusedFail = assessGreenTriageReadiness({
      evidence: `pr:41098 HEAD ${head}`,
      receiptPath,
      probe: {
        state: 'parsed',
        expectedHead: head,
        receiptHead: head,
        grade: 'L1',
        focusedCount: 1,
        focusedExit: 1,
      },
    });
    expect(focusedFail.readiness).toBe('independent-fail');
    expect(isVerifiedSignable(focusedFail.readiness)).toBe(false);
    expect(focusedFail.detail).toContain('focused exit 1');
  });
});
