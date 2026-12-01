import { describe, expect, test } from 'bun:test';
import {
  applyTriageWithSmartMerge,
  livePrTriagePolicy,
  triageRows,
  type TriageEffects,
  type TriagePr,
  type TriageRow,
} from './index.js';

const NOW_ISO = '2026-12-01T04:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const H = (n: number) => n.toString(16).padStart(40, 'a');

function makePr(pr: number, overrides: Partial<TriagePr> = {}): TriagePr {
  return {
    pr,
    head: H(pr),
    base: 'main',
    draft: true,
    title: `PR #${pr}`,
    labels: [],
    headAt: { at: NOW_MS - 3_600_000, source: 'commit' },
    held: false,
    green: null,
    olderReceipt: false,
    redSteps: [],
    landRefusals: [],
    cell: { id: `CELL-${pr}`, status: 'yellow' },
    ...overrides,
  };
}

describe('SMART-MERGE-TRIAGE-C-WIRE', () => {
  const pol = livePrTriagePolicy()!;

  test('class-c merge-conflict resolved by smart-merge refresh queues pregate and opens 0 author incidents; failure opens 1 incident via caseFor', async () => {
    const prs = [
      makePr(201, { redSteps: ['merge-main'] }),
      makePr(202, { landRefusals: ['merge-conflict'] }),
      makePr(203, { landRefusals: ['merge-conflict'] }),
    ];
    const rows = triageRows(prs, pol, NOW_MS);
    expect(rows.map(r => [r.pr, r.cls, r.incident])).toEqual([
      [201, 'incident', 'merge-conflict'],
      [202, 'incident', 'merge-conflict'],
      [203, 'incident', 'merge-conflict'],
    ]);

    const launched: number[] = [];
    const readied: number[] = [];
    let incidentRows: readonly TriageRow[] = [];

    const fx: TriageEffects = {
      ready: (pr) => { readied.push(pr); return { ok: true }; },
      close: () => ({ ok: true }),
      launchPregate: (pr) => { launched.push(pr); return { ok: true, pid: 1000 + pr }; },
      alive: () => true,
      incidents: (inc) => {
        incidentRows = inc;
        return { opened: inc.map(r => `pr-${r.pr}-${r.incident}`), open: inc.length };
      },
      smartMergeRefresh: async (row) => {
        if (row.pr === 201) return { result: 'merged', newHead: H(9201), method: 'merge', resolved: [], pushed: true };
        if (row.pr === 202) return { result: 'conflict', method: 'merge', card: 'semantic conflict in src/shared.ts', remaining: [] };
        return { result: 'busy', why: 'hand worktree has uncommitted changes' };
      },
    };

    const out = await applyTriageWithSmartMerge(rows, pol, fx, {}, new Date(NOW_ISO));

    expect(out.smartMerge).toEqual({
      attempted: 3,
      resolved: 1,
      deletionLinesAppended: 0,
      escalated: 1,
      deferred: 1,
    });
    expect(launched).toEqual([201]);
    expect(readied).toEqual([]);
    expect(incidentRows).toHaveLength(1);
    expect(incidentRows[0]!.pr).toBe(202);
    expect(incidentRows[0]!.why).toContain('smart-merge conflict');
    expect(out.incidents).toEqual({ opened: ['pr-202-merge-conflict'], open: 1 });
    expect(out.acts.find(a => a.pr === 201)).toMatchObject({ state: 'launched', head: H(9201) });
    expect(out.acts.find(a => a.pr === 202)).toMatchObject({ state: 'case' });
    expect(out.acts.find(a => a.pr === 203)).toMatchObject({ state: 'deferred' });
  });

  test('stale-base-revert with intentional deletionLines auto-appends declarations to PR body and queues pregate with 0 incidents', async () => {
    const prs = [
      makePr(301, { landRefusals: ['stale-base-revert'] }),
      makePr(302, { landRefusals: ['stale-base-revert'] }),
    ];
    const rows = triageRows(prs, pol, NOW_MS);
    expect(rows.map(r => [r.pr, r.cls, r.incident])).toEqual([
      [301, 'incident', 'stale-base-revert'],
      [302, 'incident', 'stale-base-revert'],
    ]);

    const prBodies: Record<number, string> = { 301: 'Initial body', 302: 'Initial body' };
    const launched: number[] = [];
    let incidentRows: readonly TriageRow[] = [];

    const fx: TriageEffects = {
      ready: () => ({ ok: true }),
      close: () => ({ ok: true }),
      launchPregate: (pr) => { launched.push(pr); return { ok: true, pid: 2000 + pr }; },
      alive: () => true,
      incidents: (inc) => {
        incidentRows = inc;
        return { opened: inc.map(r => `pr-${r.pr}-${r.incident}`), open: inc.length };
      },
      appendDeletionLines: (row) => {
        if (row.pr === 301) {
          const line = '삭제: src/legacy/old.ts — superseded by kit';
          prBodies[301] = `${prBodies[301]}\n\n${line}\n`;
          return { ok: true, appended: [line], genuine: 0 };
        }
        return { ok: false, appended: [], genuine: 1 };
      },
      smartMergeRefresh: async (row) => {
        // Only #302 reaches refresh because #301 was resolved by deletionLines declaration.
        expect(row.pr).toBe(302);
        return { result: 'guard', method: 'merge', card: 'revert guard refused genuine deletion of main' };
      },
    };

    const out = await applyTriageWithSmartMerge(rows, pol, fx, {}, new Date(NOW_ISO));

    expect(out.smartMerge).toEqual({
      attempted: 1,
      resolved: 1,
      deletionLinesAppended: 1,
      escalated: 1,
      deferred: 0,
    });
    expect(prBodies[301]).toContain('삭제: src/legacy/old.ts');
    expect(launched).toEqual([301]);
    expect(incidentRows).toHaveLength(1);
    expect(incidentRows[0]!.pr).toBe(302);
    expect(incidentRows[0]!.why).toContain('smart-merge guard');
  });
});
