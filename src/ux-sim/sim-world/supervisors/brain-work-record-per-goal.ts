// BRAIN-WORK-RECORD-PER-GOAL — Each ended goal records brain, body, tool calls, peak memory, and first-review core count.
// Drives the shipped entry `liveBodyRuns` and the real stage-ledger review store in `ctx.universeRoot` (no network/login/keys).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveBodyRuns } from '../../../kit/fleet-conductor/body-record-live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL_MEASURED = 'GOAL-MEASURED';
const GOAL_UNMEASURED = 'GOAL-UNMEASURED';
const STARTED_AT = '2026-12-25T09:50:00.000Z';
const ENDED_AT = '2026-12-25T10:00:00.000Z';
const BEFORE_REVIEW = new Date('2026-12-25T10:05:00.000Z');
const FIRST_REVIEW_AT = new Date('2026-12-25T10:15:00.000Z');
const SECOND_REVIEW_AT = new Date('2026-12-25T10:30:00.000Z');
const NOW = new Date('2026-12-25T11:00:00.000Z');

function writeLedger(stateRoot: string): void {
  const conductorDir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  mkdirSync(conductorDir, { recursive: true });
  writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
    goals: {
      [GOAL_MEASURED]: { id: GOAL_MEASURED, pr: 101, state: 'done', progressAt: ENDED_AT },
      [GOAL_UNMEASURED]: { id: GOAL_UNMEASURED, state: 'failed', progressAt: ENDED_AT },
    },
    batches: {
      'batch-measured': {
        id: 'batch-measured',
        host: 'sim-host',
        goals: [GOAL_MEASURED],
        at: STARTED_AT,
        finishedAt: ENDED_AT,
        state: 'harvested',
        executionPath: 'capsule',
        brain: { payer: 'agy', model: 'gemini-3-pro' },
        brainRan: 'agy',
        produced: { [GOAL_MEASURED]: 'pr:101' },
        outcomes: [{
          goal: GOAL_MEASURED,
          class: 'pr',
          reason: 'Shipped to PR #101',
          wallMin: 10,
          peakRssMb: 128,
          toolCalls: 7,
          body: 'child-harness',
        }],
      },
      'batch-unmeasured': {
        id: 'batch-unmeasured',
        host: 'sim-host',
        goals: [GOAL_UNMEASURED],
        at: STARTED_AT,
        finishedAt: ENDED_AT,
        state: 'harvested',
        executionPath: 'subagent',
        brain: { payer: 'openai-codex', model: 'codex-sim' },
        brainRan: 'openai-codex',
        outcomes: [{
          goal: GOAL_UNMEASURED,
          class: 'agent-fail',
          reason: 'stopped',
          wallMin: 4,
          peakRssMb: null,
          body: 'subagent',
        }],
      },
    },
    pregates: {},
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRAIN-WORK-RECORD-PER-GOAL',
    title: 'Each ended goal records brain, body, tool calls, peak memory, and first-review core count',
    async run(ctx) {
      mkdirSync(ctx.universeRoot, { recursive: true });

      // E1 (cleanup after mid-run failure): open a universe dir, fail in the middle of the C1 check, verify finally cleans up.
      const abortedRoot = mkdtempSync(join(ctx.universeRoot, 'brain-work-record-abort-'));
      let abortedCaught = false;
      try {
        writeLedger(abortedRoot);
        throw new Error('synthetic mid-run C1 failure');
      } catch {
        abortedCaught = true;
      } finally {
        rmSync(abortedRoot, { recursive: true, force: true });
      }
      if (!abortedCaught || existsSync(abortedRoot)) {
        return simWorldFailure('aborted run did not clean up its isolated stateRoot in finally', 'cleanup-failed');
      }

      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'brain-work-record-'));
      try {
        writeLedger(stateRoot);

        // Before any review arrives: firstReviewCoreCount must be 'unmeasured', never 0.
        const before = liveBodyRuns(24, undefined, stateRoot, BEFORE_REVIEW).runs;
        const beforeMeasured = before.find(r => r.goal === GOAL_MEASURED);
        if (!beforeMeasured || beforeMeasured.firstReviewCoreCount !== 'unmeasured') {
          return simWorldFailure(
            `before review expected firstReviewCoreCount='unmeasured', got ${String(beforeMeasured?.firstReviewCoreCount)}`,
            'pre-review-must-be-unmeasured',
          );
        }

        // U1: first review arrives after goal ended (10:15 > 10:00) with 2 core findings and 1 edge finding;
        // a later review (10:30) passes with 0 core findings — the record keeps the FIRST review's core count (2).
        const { policy } = loadReviewStagePolicy();
        if (!policy) return simWorldFailure('review stage policy failed to load', 'review-policy-missing');
        const io = { store: fileReviewLedgerStore(stateRoot), policy };
        const first = recordReviewResult(io, {
          pr: 101,
          head: 'aaaaaaa11111',
          actor: 'review-loop',
          via: 'review-loop',
          reviewer: 'codex',
          reviewed: true,
          verdict: 'fail',
          findings: [
            { text: 'core finding 1', class: 'core' },
            { text: 'core finding 2', class: 'core' },
            { text: 'edge finding 1', class: 'edge' },
          ],
        }, FIRST_REVIEW_AT);
        if (!first.ok) return simWorldFailure(`first review write failed: ${first.reason}`, 'review-write-failed');

        const second = recordReviewResult(io, {
          pr: 101,
          head: 'bbbbbbb22222',
          actor: 'review-loop',
          via: 'review-loop',
          reviewer: 'codex',
          reviewed: true,
          verdict: 'pass',
          findings: [],
        }, SECOND_REVIEW_AT);
        if (!second.ok) return simWorldFailure(`second review write failed: ${second.reason}`, 'review-write-failed');

        const { runs } = liveBodyRuns(24, undefined, stateRoot, NOW);
        const measuredRuns = runs.filter(r => r.goal === GOAL_MEASURED);
        const unmeasuredRuns = runs.filter(r => r.goal === GOAL_UNMEASURED);
        const measured = measuredRuns[0];
        const unmeasured = unmeasuredRuns[0];

        const missing: string[] = [];
        const diffs: string[] = [];

        if (measuredRuns.length !== 1 || unmeasuredRuns.length !== 1 || !measured || !unmeasured) {
          missing.push('oneRecordPerGoal');
          diffs.push(`expected 1 record per ended goal, got measured=${measuredRuns.length} unmeasured=${unmeasuredRuns.length}`);
        } else {
          if (measured.brain?.payer !== 'agy' || measured.body !== 'capsule' || unmeasured.brain?.payer !== 'openai-codex' || unmeasured.body !== 'subagent') {
            missing.push('brainOrBody');
            diffs.push(`brain/body mismatch: measured=${measured.brain?.payer}/${measured.body}, unmeasured=${unmeasured.brain?.payer}/${unmeasured.body}`);
          }
          // #53183: peakRssMb preserves measured number and names missing memory 'unmeasured', never 0.
          if (measured.peakRssMb !== 128 || unmeasured.peakRssMb !== 'unmeasured') {
            missing.push('peakRssMb');
            diffs.push(`peakRssMb expected 128/'unmeasured', got ${String(measured.peakRssMb)}/${String(unmeasured.peakRssMb)}`);
          }
          // C1 + E1: toolCalls must be recorded (7) and 'unmeasured' when absent, never 0.
          if (measured.toolCalls !== 7 || unmeasured.toolCalls !== 'unmeasured') {
            missing.push('toolCalls');
            diffs.push(`toolCalls expected 7/'unmeasured', got ${String(measured.toolCalls)}/${String(unmeasured.toolCalls)}`);
          }
          // C1 + E1 + U1: firstReviewCoreCount reflects first post-completion review (2) and 'unmeasured' when absent, never 0.
          if (measured.firstReviewCoreCount !== 2 || unmeasured.firstReviewCoreCount !== 'unmeasured') {
            missing.push('firstReviewCoreCount');
            diffs.push(`firstReviewCoreCount expected 2/'unmeasured', got ${String(measured.firstReviewCoreCount)}/${String(unmeasured.firstReviewCoreCount)}`);
          }
        }

        // Corrupt review ledger line must never become 0 — stays 'unmeasured'.
        writeFileSync(join(stateRoot, 'stage-ledger', 'review.jsonl'), '{broken json\n');
        const corruptMeasured = liveBodyRuns(24, undefined, stateRoot, NOW).runs.find(r => r.goal === GOAL_MEASURED);
        if (!corruptMeasured || corruptMeasured.firstReviewCoreCount !== 'unmeasured') {
          missing.push('corruptReviewUnmeasured');
          diffs.push(`corrupt review ledger expected 'unmeasured', got ${String(corruptMeasured?.firstReviewCoreCount)}`);
        }

        ctx.recorder.event('brain-work-record-per-goal', {
          seed: ctx.seed,
          recordCount: runs.length,
          missing,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 4,
          completed: missing.length === 0 ? 4 : 4 - missing.length,
          hints: 0,
        });

        if (missing.length > 0) {
          return simWorldFailure(diffs.join('; '), `body-record.ts omits ${missing.join(' and ')}`);
        }
        return { ok: true };
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
