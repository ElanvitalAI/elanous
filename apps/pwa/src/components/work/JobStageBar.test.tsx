import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkBoard } from '@/lib/work-canvas-board';
import {
  HUMAN_WAIT_COLOR,
  JobStageBar,
  JobStageList,
  jobFromWorkBoard,
  readJobStageTimings,
  summarizeJobStages,
} from './JobStageBar';

describe('JOB-STAGE-BAR', () => {
  test('renders one stacked color-coded bar per job with every stage, human wait, and exact total sum', () => {
    const html = renderToStaticMarkup(
      createElement(JobStageList, {
        jobs: [
          {
            id: 'job-1',
            title: 'Build studio pack',
            stages: [
              { id: 'plan', label: 'Plan', durationMs: 12_400 },
              { id: 'build', label: 'Build', durationMs: 12_400 },
              { id: 'review', label: 'Waiting for a person', kind: 'human-wait', durationMs: 5_200 },
            ],
          },
          {
            id: 'job-2',
            title: 'Publish release',
            stages: [
              { id: 'pack', label: 'Pack', startedAt: '2026-12-25T10:00:00.000Z', endedAt: '2026-12-25T10:00:40.000Z' },
              { id: 'sign', label: 'Sign', startedAt: '2026-12-25T10:00:40.000Z', endedAt: '2026-12-25T10:01:00.000Z' },
            ],
            humanWaitMs: 15_000,
          },
        ],
      }),
    );

    // One bar per job
    expect(html.match(/data-job-stage-bar=/g)?.length).toBe(2);
    // Job 1: 12.4s + 12.4s + 5.2s = 30.0s (apportioned to 13s + 12s + 5s = 30s)
    expect(html).toContain('Total: 30s');
    expect(html).toContain('Waiting for a person: 5s');
    expect(html).toContain('Plan</span><span class="tabular-nums">13s</span>');
    expect(html).toContain('Build</span><span class="tabular-nums">12s</span>');
    // Job 2: 40s + 20s + 15s = 75s = 1m 15s
    expect(html).toContain('Total: 1m 15s');
    expect(html).toContain('Waiting for a person: 15s');
    expect(html).toContain(HUMAN_WAIT_COLOR);

    // Arithmetic check on summary
    const s1 = summarizeJobStages({
      id: 'job-1',
      title: 'Build studio pack',
      stages: [
        { id: 'plan', label: 'Plan', durationMs: 12_400 },
        { id: 'build', label: 'Build', durationMs: 12_400 },
        { id: 'review', label: 'Waiting for a person', kind: 'human-wait', durationMs: 5_200 },
      ],
    });
    const sumUnits = s1.stages.reduce((acc, s) => acc + (s.displayUnits ?? 0), 0);
    expect(sumUnits).toBe(s1.totalUnits!);
  });

  test('missing, empty, or unreadable stage timings are labeled "not measured" and never shown as 0', () => {
    const partialHtml = renderToStaticMarkup(
      createElement(JobStageBar, {
        job: {
          id: 'job-partial',
          title: 'Partial job',
          stages: [
            { id: 'fetch', label: 'Fetch', durationMs: 10_000 },
            { id: 'verify', label: 'Verify', durationMs: null },
            { id: 'broken', label: 'Broken', durationMs: Number.NaN, readError: 'EIO' },
          ],
          humanWaitMs: null,
        },
      }),
    );

    expect(partialHtml).toContain('data-job-stage-item="verify" data-stage-kind="stage" data-stage-measured="false"');
    expect(partialHtml).toContain('data-job-stage-item="broken" data-stage-kind="stage" data-stage-measured="false"');
    expect(partialHtml).toContain('Verify</span><span class="tabular-nums">not measured</span>');
    expect(partialHtml).toContain('Broken</span><span class="tabular-nums">not measured</span>');
    expect(partialHtml).toContain('Waiting for a person: not measured');
    expect(partialHtml).toContain('Total: 10s');

    // Empty stage list
    const emptyHtml = renderToStaticMarkup(
      createElement(JobStageBar, { job: { id: 'job-empty', title: 'Empty job', stages: [] } }),
    );
    expect(emptyHtml).toContain('data-total-measured="false"');
    expect(emptyHtml).toContain('Total: not measured');
    expect(emptyHtml).not.toContain('Total: 0s');

    // Failed timing read via readJobStageTimings
    const failedRead = readJobStageTimings('{not-valid-json');
    expect(failedRead.timingReadError).toBeTruthy();
    const failedHtml = renderToStaticMarkup(
      createElement(JobStageBar, {
        job: { id: 'job-fail', title: 'Unreadable job', ...failedRead },
      }),
    );
    expect(failedHtml).toContain('data-total-measured="false"');
    expect(failedHtml).toContain('Total: not measured');
    expect(failedHtml).not.toContain('Total: 0s');

    // Empty timing read
    const emptyRead = readJobStageTimings('   ');
    expect(emptyRead.timingReadError).toBe('empty stage timings');
    const emptyReadSummary = summarizeJobStages({ id: 'job-empty-read', title: 'Empty read', ...emptyRead });
    expect(emptyReadSummary.totalMeasured).toBe(false);
    expect(emptyReadSummary.totalLabel).toBe('not measured');
  });

  test('renders a large stage list in one bar with consistent total', () => {
    const stages = Array.from({ length: 120 }, (_, i) => ({
      id: `s-${i}`,
      label: `Stage ${i + 1}`,
      durationMs: 1_000,
    }));
    const html = renderToStaticMarkup(
      createElement(JobStageBar, { job: { id: 'job-large', title: 'Large job', stages, humanWaitMs: 30_000 } }),
    );
    expect(html.match(/data-job-stage-bar=/g)?.length).toBe(1);
    expect(html).toContain('data-stage-count="121"');
    expect(html).toContain('Total: 2m 30s');
    expect(html).toContain('Waiting for a person: 30s');
  });

  test('jobFromWorkBoard extracts stage work and human wait intervals', () => {
    const board: WorkBoard = {
      organ: 'org-1',
      gen: 1,
      title: 'Studio build',
      goal: null,
      project: null,
      captain: null,
      depts: {},
      columns: [
        {
          id: 'done',
          label: 'Done',
          total: 2,
          cards: [
            {
              id: 'c1',
              node: 'c1',
              decision: null,
              label: 'Draft',
              dept: null,
              owner: { kind: 'elan', id: 'e1', name: 'Elan', dept: null, deptLabel: null, color: '#000' },
              kind: 'llm',
              kindDerived: false,
              status: 'done',
              column: 'done',
              startedAt: '2026-12-25T10:00:00.000Z',
              endedAt: '2026-12-25T10:00:25.000Z',
              elapsedMs: 25_000,
              note: null,
              ask: null,
              deps: [],
              inputs: [],
              artifacts: [],
              log: [
                { seq: 1, at: '2026-12-25T10:00:10.000Z', type: 'human.needed', text: 'Approve?' },
                { seq: 2, at: '2026-12-25T10:00:20.000Z', type: 'human.replied', text: 'Yes' },
              ],
              lastSeq: 2,
            },
            {
              id: 'c2',
              node: 'c2',
              decision: null,
              label: 'Unmeasured step',
              dept: null,
              owner: { kind: 'elan', id: 'e1', name: 'Elan', dept: null, deptLabel: null, color: '#000' },
              kind: 'code',
              kindDerived: false,
              status: 'waiting',
              column: 'todo',
              startedAt: null,
              endedAt: null,
              elapsedMs: null,
              note: null,
              ask: null,
              deps: [],
              inputs: [],
              artifacts: [],
              log: [],
              lastSeq: 0,
            },
          ],
        },
      ],
      progress: { done: 1, total: 2 },
      checks: [],
      dissolved: false,
      end: null,
      startedAt: null,
      lastAt: null,
      lastSeq: 2,
    };

    const job = jobFromWorkBoard(board);
    const summary = summarizeJobStages(job);
    expect(summary.totalLabel).toBe('25s');
    expect(summary.humanWaitLabel).toBe('10s');
    expect(summary.stages.find((s) => s.id === 'c1')?.displayDuration).toBe('15s');
    expect(summary.stages.find((s) => s.id === 'c2')?.displayDuration).toBe('not measured');
  });
});
