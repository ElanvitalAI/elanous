import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePlanWire } from '../../../code-edit/plan-wire.js';
import { CONTINUE_REASON, continueBanner, dimContinueBanner, isContinueBanner } from '../../../tui/chat/continue-banner.js';
import {
  createGoalContinue,
  FILE_WRITE_FAILED_CONTINUE_PROMPT,
  missingPlanArtifacts,
  turnHasUnresolvedFileWrite,
} from '../../../tui/input/goal-continue.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const TURN_GIVEUP_SCENE_IDS = [
  'TURN-GIVEUP-ROUTE-REENTER',
  'TURN-GIVEUP-DELEGATION-INLINE',
  'TURN-GIVEUP-CONTINUE-ROWS',
  'TURN-GIVEUP-FANOUT-NOT-VERIFY',
  'TURN-GIVEUP-TWO-FOLDERS-INLINE',
  'TURN-GIVEUP-FILE-WRITE-FAIL-CONTINUE',
] as const;

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('TURN-GIVES-UP-NO-WORK sim-world & two-folder synthetic TUI capture', () => {
  test('all 6 TURN-GIVEUP scenarios pass across seeds 1..5 and both engines (legacy + graph)', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'turn-giveup-sim-5x2-'));
    const packRoot = join(import.meta.dir, '../../worlds');
    const expectFile = join(packRoot, 'expect', 'capsule-events.json');
    try {
      const results: Array<{ scene: string; seed: number; engine: string; verdict: string; actual: string }> = [];
      for (const scene of TURN_GIVEUP_SCENE_IDS) {
        for (const seed of SEEDS) {
          const out = await runSimWorldPackInProcess({
            world: 'capsule-events',
            only: scene,
            seed,
            engine: 'both',
            packRoot,
            expectFile,
            expectBaseFile: null,
            runDir: join(runRoot, `${scene}-s${seed}`),
          });
          expect(out.rows).toHaveLength(2);
          for (const row of out.rows) {
            results.push({
              scene: row.scenario,
              seed: row.seed,
              engine: row.engine,
              verdict: row.verdict,
              actual: row.actual,
            });
            expect({
              scene: row.scenario,
              seed: row.seed,
              engine: row.engine,
              actual: row.actual,
              verdict: row.verdict,
            }).toEqual({
              scene: row.scenario,
              seed: row.seed,
              engine: row.engine,
              actual: 'pass',
              verdict: 'pass',
            });
          }
        }
      }
      expect(results).toHaveLength(TURN_GIVEUP_SCENE_IDS.length * SEEDS.length * 2);
      expect(results.every(row => row.verdict === 'pass' && row.actual === 'pass')).toBe(true);
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
    }
  }, 60_000); // 출처: graphs/policies/sim-at-land.yaml seed 1..5 × 2 engines (60 runs)

  test('synthetic TUI pty snapshot across two fresh folders records missing-artifact continuation, saved file, and grounded evidence', () => {
    const root = mkdtempSync(join(tmpdir(), 'turn-giveup-tui-pty-2folders-'));
    try {
      const folders = [
        { name: 'small-repo', evidenceFile: 'src/memory/store.ts' },
        { name: 'codex-copy', evidenceFile: 'codex-rs/core/src/memories/storage.rs' },
      ] as const;
      const snapshots: Array<{ folder: string; lines: string[]; fileExists: boolean; evidencePath: string }> = [];

      for (const folder of folders) {
        const dir = join(root, folder.name);
        const sourcePath = join(dir, folder.evidenceFile);
        mkdirSync(join(sourcePath, '..'), { recursive: true });
        writeFileSync(sourcePath, `// memory source for ${folder.name}\n`);
        const contractPath = join(dir, 'MEMORY-CONTRACT.md');
        const plan = parsePlanWire({
          version: 2,
          versionAtTurnStart: 1,
          steps: [{ step: `write contract in ${folder.name}`, status: 'completed', artifacts: [contractPath] }],
        });
        const banners: string[] = [];
        const gc = createGoalContinue({
          startTurnIfIdle: (input, opts) => {
            expect(input).toBe(FILE_WRITE_FAILED_CONTINUE_PROMPT);
            banners.push(continueBanner('goal-continue', opts.reason));
            return { opened: true, turnId: `${folder.name}-cont-1` };
          },
          isEnabled: () => true,
          planNudge: true,
          defer: () => {},
          log: () => {},
        });

        const failedRows = [
          { role: 'tool', toolName: 'Glob', toolArgs: { pattern: '**/*memor*' }, toolResult: { ok: true, files: [sourcePath] } },
          { role: 'tool', toolName: 'Write', toolArgs: { file_path: contractPath }, toolResult: { ok: false, error: 'ENOSPC' } },
        ];
        expect(turnHasUnresolvedFileWrite(failedRows)).toBe(true);
        expect(missingPlanArtifacts(plan)).toEqual([contractPath]);

        gc.noteTurnEnded({
          lines: ['구현 내용을 확인하기 전에는 이 항목들을 사실로 단정할 수 없습니다.'],
          plan,
          rows: failedRows,
        });
        const first = gc.check();
        expect(first).toEqual({ opened: true, reason: 'file-write-failed' });
        expect(banners).toEqual(['↻ Continuing (saving requested artifact)']);
        expect(isContinueBanner(banners[0]!)).toBe(true);
        expect(dimContinueBanner(banners[0]!)).toBe('\x1b[2m↻ Continuing (saving requested artifact)\x1b[22m');

        writeFileSync(contractPath, `# Memory Contract (${folder.name})\nEvidence: ${folder.evidenceFile}\n`);
        const savedRows = [
          { role: 'tool', toolName: 'Write', toolArgs: { file_path: contractPath }, toolResult: { ok: true, path: contractPath } },
        ];
        expect(turnHasUnresolvedFileWrite(savedRows)).toBe(false);
        expect(missingPlanArtifacts(plan)).toEqual([]);
        gc.noteTurnEnded({ lines: [`Saved ${contractPath}`], plan, rows: savedRows });
        expect(gc.check()).toEqual({ opened: false, reason: 'not-armed' });

        const ptyLines = [
          `cwd: ${dir}`,
          `• Glob **/*memor* -> ${folder.evidenceFile}`,
          `✗ Write ${contractPath} (ENOSPC)`,
          banners[0]!,
          `✔ Write ${contractPath}`,
          `Evidence: ${folder.evidenceFile}`,
        ];
        snapshots.push({
          folder: folder.name,
          lines: ptyLines,
          fileExists: existsSync(contractPath) && readFileSync(contractPath, 'utf8').includes(folder.evidenceFile),
          evidencePath: folder.evidenceFile,
        });
      }

      expect(snapshots).toHaveLength(2);
      for (const snap of snapshots) {
        expect(snap.fileExists).toBe(true);
        expect(snap.lines.some(line => line === continueBanner('goal-continue', CONTINUE_REASON.missingArtifact))).toBe(true);
        expect(snap.lines.some(line => line.includes(snap.evidencePath))).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
