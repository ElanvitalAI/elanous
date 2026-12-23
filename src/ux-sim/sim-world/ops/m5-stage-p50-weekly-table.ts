// M5-STAGE-P50-WEEKLY-TABLE — Weekly stage p50 table marks the M4 completion baseline and produces one complete weekly table.
// Done-when (observable):
// 1. Weekly (7d) table marks M4 (0.4.23) completion baseline stages (`M4(0.4.23)`) separately from post-M4 stages (`-`) and reports pending/incomplete when observations are missing.
// 2. Carried and out-of-window (>7d) rows are excluded from p50 and completion counts.
// 3. Complete 7d stage observations across all 13 stages produce exact independent p50 values, `M4 completion baseline (0.4.23): 8/8 stages with p50 (complete)`, and `weekly table: 13/13 stages observed (complete)` via both `stageSlotsTable` and the real `pipeline stage-slots` CLI command.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { stageSlotRows, stageSlotsTable } from '../../../cli/stage-slots-cli.js';
import { registerStageSlotsCommand } from '../../../cli/stage-slots-command.js';
import { recordStageSignal, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { publishStageSlots } from '../../../kit/stage-slots/node.js';
import { stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { policy, StageSlotsWorld } from '../supervisors/stage-slots.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const stageSamples: ReadonlyArray<{
  stage: string;
  display: string;
  waiting: number;
  waitMinutes: number[];
  expectedP50: number;
  baseline: string;
}> = [
  { stage: 'land', display: 'land', waiting: 4, waitMinutes: [3, 5, 7], expectedP50: 5, baseline: 'M4(0.4.23)' },
  { stage: 'test', display: 'test', waiting: 2, waitMinutes: [4, 6, 8], expectedP50: 6, baseline: 'M4(0.4.23)' },
  { stage: 'impl', display: 'impl', waiting: 6, waitMinutes: [10, 14, 18], expectedP50: 14, baseline: 'M4(0.4.23)' },
  { stage: 'review', display: 'review', waiting: 3, waitMinutes: [12, 20, 28], expectedP50: 20, baseline: 'M4(0.4.23)' },
  { stage: 'release', display: 'release', waiting: 1, waitMinutes: [2, 4, 6], expectedP50: 4, baseline: 'M4(0.4.23)' },
  { stage: 'author', display: 'authoring', waiting: 2, waitMinutes: [7, 9, 11], expectedP50: 9, baseline: 'M4(0.4.23)' },
  { stage: 'fleet-impl', display: 'fleet-impl', waiting: 7, waitMinutes: [11, 15, 19], expectedP50: 15, baseline: '-' },
  { stage: 'judge', display: 'judge', waiting: 2, waitMinutes: [6, 10, 14], expectedP50: 10, baseline: '-' },
  { stage: 'repair', display: 'repair', waiting: 3, waitMinutes: [9, 13, 17], expectedP50: 13, baseline: '-' },
  { stage: 'cheap-check', display: 'cheap-check', waiting: 4, waitMinutes: [1, 3, 5], expectedP50: 3, baseline: '-' },
  { stage: 'cleanup', display: 'cleanup', waiting: 1, waitMinutes: [2, 5, 8], expectedP50: 5, baseline: '-' },
  { stage: 'gate', display: 'gate', waiting: 5, waitMinutes: [8, 12, 16], expectedP50: 12, baseline: 'M4(0.4.23)' },
  { stage: 'rail', display: 'rail', waiting: 1, waitMinutes: [5, 7, 9], expectedP50: 7, baseline: 'M4(0.4.23)' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-STAGE-P50-WEEKLY-TABLE',
    title: 'Weekly stage p50 table marks the M4 completion baseline and produces one complete weekly table',
    async run(ctx) {
      const startMs = Date.now();
      const world = new StageSlotsWorld();
      const nowMs = world.now;
      const dayMs = 24 * 60 * 60_000;
      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const signalsFile = stageSignalsPath(stateRoot);

      // 1. Empty state root: no fabricated zeros, M4 baseline marked pending, weekly table incomplete.
      const emptyTable = stageSlotsTable({ stateRoot }, nowMs);
      assert(emptyTable.includes('Stage slots · 7d · latest change per stage · - = no observation'));
      assert(emptyTable.includes('M4 completion baseline (0.4.23): 0/8 stages with p50 (pending) · weekly table: 0/13 stages observed (incomplete)'));
      for (const s of stageSamples) {
        const line = emptyTable.split('\n').find(row => row.startsWith(`${s.display} `));
        assert(line, `missing empty row for ${s.display}`);
        const cols = line.trim().split(/\s+/u);
        assert.equal(cols[1], '-', `${s.display} empty queue`);
        assert.equal(cols[2], '-', `${s.display} empty p50`);
        assert.equal(cols[7], s.baseline, `${s.display} empty baseline`);
      }

      // 2. Out-of-window (>7d), future, and carried rows are excluded; partial baseline stays pending.
      const writeSignal = (stage: string, atMs: number, waiting: number, waitMinutes: number[], extra: Record<string, unknown> = {}) => {
        if (!recordStageSignal({
          at: new Date(atMs).toISOString(),
          stage,
          cap: 2,
          waiting,
          done: 0,
          refused: {},
          waitMinutes,
          ...extra,
        }, { path: signalsFile, keepRows: policy.signalsKeepRows })) {
          throw new Error(`failed to write signal for ${stage}`);
        }
      };

      writeSignal('land', nowMs - 8 * dayMs, 99, [999]);
      writeSignal('land', nowMs + 60_000, 88, [888]);
      writeSignal('test', nowMs - dayMs, 77, [777], { carried: 'busy' });

      const partialTable = stageSlotsTable({ stateRoot }, nowMs);
      assert(partialTable.includes('M4 completion baseline (0.4.23): 0/8 stages with p50 (pending) · weekly table: 0/13 stages observed (incomplete)'));

      // 3. Record real allocator resize for review inside the 7d window + all 13 stage observations.
      const prevSnap = stageSlotsTick({
        now: nowMs - 20 * 60_000,
        policy,
        signalRows: [],
        prev: null,
        hosts: world.hosts,
        testHosts: world.hosts.map(h => ({ ...h, ncpu: 16 })),
        implHosts: world.hosts,
        fleetRoom: world.hosts.length,
        ghShareLeft: 0.8,
        review: { unblocked: ['terra', 'claude-acp'] },
      }).snapshot;
      writeSignal('review', nowMs - 20 * 60_000, 30, [12, 20, 28]);
      writeSignal('review', nowMs - 10 * 60_000, 30, [12, 20, 28]);
      writeSignal('review', nowMs - 5 * 60_000, 30, [12, 20, 28]);
      const grownSnap = stageSlotsTick({
        now: nowMs - 5 * 60_000,
        policy,
        signalRows: [{ at: new Date(nowMs - 20 * 60_000).toISOString(), stage: 'review', waiting: 30, cap: 2, done: 0, refused: {}, waitMinutes: [12, 20, 28] },
          { at: new Date(nowMs - 10 * 60_000).toISOString(), stage: 'review', waiting: 30, cap: 2, done: 0, refused: {}, waitMinutes: [12, 20, 28] },
          { at: new Date(nowMs - 5 * 60_000).toISOString(), stage: 'review', waiting: 30, cap: 2, done: 0, refused: {}, waitMinutes: [12, 20, 28] }],
        prev: prevSnap,
        hosts: world.hosts,
        testHosts: world.hosts.map(h => ({ ...h, ncpu: 16 })),
        implHosts: world.hosts,
        fleetRoom: world.hosts.length,
        ghShareLeft: 0.8,
        review: { unblocked: ['terra', 'claude-acp'] },
      }).snapshot;
      if (!publishStageSlots(grownSnap, 'live', [], 'weekly-review-grow', stateRoot)) {
        return simWorldFailure('publish-stage-slots-failed', 'Could not publish grown snapshot');
      }

      for (const s of stageSamples) {
        if (s.stage === 'review') {
          writeSignal(s.stage, nowMs - 60_000, s.waiting, s.waitMinutes);
          continue;
        }
        writeSignal(s.stage, nowMs - 2 * dayMs, s.waiting, s.waitMinutes);
      }

      const structured = stageSlotRows({ stateRoot }, nowMs);
      assert.equal(structured.duration, '7d');
      assert.equal(structured.baseline.release, '0.4.23');
      assert.equal(structured.baseline.observed, 8);
      assert.equal(structured.baseline.total, 8);
      assert.equal(structured.baseline.complete, true);
      assert.equal(structured.summary.observed, 13);
      assert.equal(structured.summary.total, 13);
      assert.equal(structured.summary.complete, true);

      // Drive the real CLI command (`pipeline stage-slots --state-root <dir>`).
      const output: string[] = [];
      const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
      registerStageSlotsCommand(program, { now: () => new Date(nowMs), report: line => output.push(line) });
      await program.parseAsync(['stage-slots', '--state-root', stateRoot], { from: 'user' });
      const cliTable = output.join('\n');

      assert.equal(cliTable, stageSlotsTable({ stateRoot }, nowMs));
      assert(cliTable.includes('M4 completion baseline (0.4.23): 8/8 stages with p50 (complete) · weekly table: 13/13 stages observed (complete)'));

      for (const s of stageSamples) {
        const line = cliTable.split('\n').find(row => row.startsWith(`${s.display} `));
        assert(line, `missing complete row for ${s.display}`);
        const cols = line.trim().split(/\s+/u);
        assert.equal(cols[0], s.display);
        assert.equal(cols[1], String(s.waiting), `${s.display} queue`);
        assert.equal(cols[2], String(s.expectedP50), `${s.display} p50`);
        assert.equal(cols.at(-1), s.baseline, `${s.display} baseline marker`);
        if (s.stage === 'review') {
          assert(prevSnap.stages.review.wired !== false, 'previous review stage must be wired');
          assert(grownSnap.stages.review.wired !== false, 'grown review stage must be wired');
          assert.equal(cols[3], `${prevSnap.stages.review.cap}→${grownSnap.stages.review.cap}`);
          assert.equal(cols[5], 'weekly-review-grow');
        }
      }

      ctx.recorder.event('stage-p50.weekly-table', {
        duration: structured.duration,
        baseline: structured.baseline,
        summary: structured.summary,
        cliTable,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 1,
        completed: 1,
        hints: 0,
        calls: 1,
        costUsd: 0,
        timeMs: Date.now() - startMs,
      });
      return { ok: true };
    },
  },
];
