import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runYellowGreenJudgeWith, YELLOW_GREEN_ORGAN_FILE, yellowGreenOrganRun } from './yellow-green-judge.js';

const T0 = '2026-12-09T10:05:00.000Z';

describe('yellow-green.judge shared node kind', () => {
  test('signed cells or freed/expired HOLDs become acted with declined=null', () => {
    const out = yellowGreenOrganRun({
      at: T0,
      tick: { signed: ['CELL-1', 'CELL-2'], expired: ['H-1'], freed: ['HAND-01'] },
      reviewWaiting: 0,
    });
    expect(out.declined).toBeNull();
    expect(out.acted.map(a => a.target)).toEqual(['CELL-1', 'CELL-2', 'hold:H-1', 'freed:HAND-01']);
  });

  test('greens 0 + REVIEW-LOOP review_waiting=17 offers yellow-green-judge choices and never stays silent', () => {
    const out = yellowGreenOrganRun({
      at: T0,
      tick: { kpi: { greensLastHour: 0 }, notSigned: [] },
      reviewWaiting: 17,
      unownedHolds: [{ id: 'HOLD-UNOWNED-1', cell: 'CELL-9' }],
    });
    expect(out.acted).toEqual([]);
    expect(out.declined).toContain('REVIEW-LOOP review_waiting=17');
    expect(out.choices?.map(c => `${c.action}:${c.target}`)).toEqual(['yellow-green-judge:hold:HOLD-UNOWNED-1']);

    const qOnly = yellowGreenOrganRun({
      at: T0,
      tick: { kpi: { greensLastHour: 0 } },
      reviewWaiting: 17,
    });
    expect(qOnly.choices?.map(c => `${c.action}:${c.target}`)).toEqual(['yellow-green-judge:REVIEW-LOOP']);
  });

  test('runYellowGreenJudgeWith writes organs/yellow-green-judge.json under agent home', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ygj-'));
    try {
      const res = await runYellowGreenJudgeWith({
        readLastTick: () => ({ kpi: { greensLastHour: 0, queueButler: 3 } }),
        readReviewWaiting: () => 17,
      }, { stateRoot: root, agentId: 'judge-butler', nowMs: Date.parse(T0) });
      const saved = JSON.parse(readFileSync(join(root, 'loop-agents', 'judge-butler', YELLOW_GREEN_ORGAN_FILE), 'utf8')) as {
        graph: string;
        choices?: Array<{ action: string; target: string }>;
      };
      expect(saved.graph).toBe('yellow-green.judge');
      expect(res.summary.choices?.[0]?.action).toBe('yellow-green-judge');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
