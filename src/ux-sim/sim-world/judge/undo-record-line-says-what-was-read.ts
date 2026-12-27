// UNDO-RECORD-LINE-SAYS-WHAT-WAS-READ — Undo record summary line reports actual path, row count, or not read with cause
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { liveUndoReviewContext } from '../../../kit/requirement-judge/undo-row-review.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'UNDO-RECORD-LINE-SAYS-WHAT-WAS-READ',
    title: 'Undo record summary line reports actual path, row count, or not read with cause',
    async run(ctx) {
      const previousConfig = getElanousConfigDirOverride();
      const previousTest = getTestStateRoot();
      const root = join(ctx.universeRoot, 'undo-record-line');
      const repo = join(root, 'repo');
      const stateRoot = join(root, 'state');
      const instanceRoot = join(root, 'instance');
      mkdirSync(repo, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(instanceRoot, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
      const failures: string[] = [];
      const check = (row: string, part: string, expected: unknown, seen: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(seen)) {
          failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}`);
        }
      };
      try {
        setTestStateRoot(null);
        setElanousConfigDir(instanceRoot);
        git('init', '-q');
        writeFileSync(join(repo, 'README.md'), 'init\n');
        git('add', '.');
        git('commit', '-qm', 'base');
        const main = git('rev-parse', 'HEAD');
        const instanceUndoPath = join(instanceRoot, 'undo-records');
        const stateUndoPath = join(stateRoot, 'undo-records');

        const makePorts = (mainCommit: string | null): ButlerPorts => ({
          memory: fileMemory(stateRoot),
          cellReviewContext: liveUndoReviewContext(stateRoot, repo, mainCommit),
          merged: new Set(),
          freshFacts: () => new Map(),
          readCell: () => null,
          sign: () => {},
          expireHolds: () => [],
          post: () => null,
          answerHand: () => null,
          escalateHand: () => null,
        } as unknown as ButlerPorts);

        const tickWith = (mainCommit: string | null) =>
          withPolicies({ refusal_cache_max_age_min: 60 }, () =>
            runTick({ now: new Date(), version: '9.9.9', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [] } as never, makePorts(mainCommit)));

        // 1. Empty store in instance folder (different from stateRoot)
        const emptyTick = await tickWith(main);
        ctx.recorder.event('empty-store', { line: emptyTick.undoRecords });
        check('E1', 'empty store reports 0 rows and instance path', `undo records: 0 rows read from ${instanceUndoPath}`, emptyTick.undoRecords);
        check('E1', 'empty store does not report stateRoot path', false, emptyTick.undoRecords?.includes(stateUndoPath));

        // 2. Round without a main commit
        const noMainTick = await tickWith(null);
        ctx.recorder.event('no-main', { line: noMainTick.undoRecords });
        check('E1', 'no main commit says not read with cause', 'undo records: not read; no main commit', noMainTick.undoRecords);
        check('E1', 'no main commit does not say 0 rows', false, noMainTick.undoRecords?.includes('0 rows'));

        // 3. Store in instance folder with 2 sealed records
        const makeRecord = (part: string): Measurement => ({
          cell: 'CELL-1',
          row: 'C1',
          part,
          rowHash: rowTextHash('Undo record line'),
          scene: 'judge/UNDO-RECORD-LINE-SAYS-WHAT-WAS-READ',
          sceneFiles: {},
          productFiles: {},
          commit: main,
          patch: '',
          firstRedLine: 'C1 expected true',
          greenSeeds: [1],
          without: 'red',
          server: 'worker',
          time: '2026-01-01T00:00:00.000Z',
        });
        writeUndoStore(instanceRoot, [], [makeRecord('part-1'), makeRecord('part-2')]);
        const twoRowsTick = await tickWith(main);
        ctx.recorder.event('instance-store', { line: twoRowsTick.undoRecords });
        check('C1', 'instance store reports 2 rows and instance path', `undo records: 2 rows read from ${instanceUndoPath}`, twoRowsTick.undoRecords);

        // 4. Unreadable store (broken JSONL) says not read with cause, never 0 rows
        writeFileSync(join(instanceUndoPath, 'records.jsonl'), '{broken-json\n');
        const brokenTick = await tickWith(main);
        ctx.recorder.event('broken-store', { line: brokenTick.undoRecords });
        check('C1', 'broken store says not read', true, brokenTick.undoRecords?.startsWith(`undo records: not read from ${instanceUndoPath}; `));
        check('C1', 'broken store includes error cause', true, (brokenTick.undoRecords?.length ?? 0) > `undo records: not read from ${instanceUndoPath}; `.length);
        check('C1', 'broken store does not say 0 rows', false, brokenTick.undoRecords?.includes('0 rows'));
        rmSync(instanceUndoPath, { recursive: true, force: true });
      } catch (error) {
        failures.push(`C1 scene execution: expected all parts to run, observed ${String(error)}`);
      } finally {
        if (previousConfig) setElanousConfigDir(previousConfig);
        else resetElanousConfigDir();
        setTestStateRoot(previousTest ?? null);
      }
      return failures.length ? simWorldFailure(failures[0]!, failures.join('\u2028')) : { ok: true };
    },
  },
];
