// Isolated federation chaos: roster membership is not evidence that a hand has a live pane.
// The real tick runs against an in-memory checklist; no production mail or assignments are made.
import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { runStewardSpaceNode, STEWARD_SPACE_NODES, type TickDeps } from './tick.js';

const now = Date.parse('2026-11-27T07:43:00Z');

test('a windowless hand is not assigned; after its pane appears it can take only one WIP', () => {
  const cells = ['READY-1', 'READY-2'].map((id) => ({
    id, title: id, status: 'yellow', owner: 'TC', priority: 'P1', updatedAt: new Date(now - 40 * 60_000).toISOString(),
  }));
  let hasPane = false;
  const assignments: string[] = [];
  const deps: TickDeps = {
    root: mkdtempSync(join(tmpdir(), 'steward-windowless-chaos-')),
    now: () => new Date(now),
    config: { scopes: { TC: { mode: 'live', caps: { assign: 20 } } } },
    sources: () => ({
      panes: () => ({ panes: [
        { seat: 'TC', activityState: 'working', lastEventAtMs: now },
        ...(hasPane ? [{ seat: 'TC-H1', activityState: 'idle', lastEventAtMs: now - 20 * 60_000 }] : []),
      ] }),
      checklist: () => ({ version: '0.3.38', items: cells }),
      ladder: () => buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: ['TC-H1'] }] }),
      prs: () => [], merged: () => [], receipts: () => [], verdicts: () => [],
      util: () => ({ hosts: [], ageMs: 0 }), openHands: () => [],
    }),
    effects: {
      mail: () => {},
      assignCell: (a) => {
        const cell = cells.find((c) => c.id === a.cellId);
        if (!cell) return { ok: false, error: 'unknown-cell' };
        assignments.push(`${a.cellId}:${a.seat}`);
        cell.owner = a.seat;
        return { ok: true, via: 'fake-memory' };
      },
      releaseCell: () => ({ ok: false, error: 'unexpected' }),
      dispatchPregate: () => ({ ok: false, error: 'unexpected' }),
    },
  };
  const tick = (runId: string) => {
    for (const node of STEWARD_SPACE_NODES) expect(runStewardSpaceNode(node, { runId, scope: 'TC' }, deps).outcome).toBe('ok');
  };
  tick('windowless');
  expect(assignments).toEqual([]);
  expect(cells.every((c) => c.owner === 'TC')).toBe(true);
  hasPane = true;
  tick('pane-restored');
  tick('repeat');
  expect(assignments).toHaveLength(1);
  expect(assignments[0]).toMatch(/^READY-[12]:TC-H1$/);
  expect(cells.filter((c) => c.owner === 'TC-H1')).toHaveLength(1);
});
