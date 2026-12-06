// COPILOT-ABSORB ③ — one checklist contract: the stage's review (StageState.review) and the Work board's checks fold the same
// consistency-check lines to the same items — with or without check ids — and a pending (ok: null) check never sweeps.
import { expect, test } from 'bun:test';
import { foldStage, initialStage } from './elan-stage.js';
import { elanStagePolicy } from './elan-stage-policy.js';
import { workBoard } from './work-board.js';
import { workCanvasPolicy } from './work-policy.js';
import type { OrganEvent } from './organ-event.js';

const at = '2026-12-06T10:00:00.000Z';
const lines = [
  { v: 1, seq: 1, at, organ: 'o', gen: 1, type: 'consistency-check', checks: [{ id: 'c1', label: 'report.md exists', ok: null }, { label: 'a title line', ok: null }] },
  { v: 1, seq: 2, at, organ: 'o', gen: 1, type: 'consistency-check', checks: [{ id: 'c1', label: 'report.md exists', ok: true }, { label: 'a title line', ok: false, detail: 'no # line' }] },
] as unknown as OrganEvent[];

test('stage review = Work board checks, id or no id, at every line', () => {
  const work = workCanvasPolicy();
  const policy = elanStagePolicy(work);
  for (let n = 1; n <= lines.length; n += 1) {
    const stage = foldStage(lines.slice(0, n) as never, policy, initialStage());
    const board = workBoard(lines.slice(0, n), work, new Date(at));
    const view = (l: readonly { id?: string; label: string; ok: boolean | null; detail?: string | null }[]) => l.map((c) => [c.id, c.label, c.ok, c.detail ?? null]);
    expect(view(stage.review)).toEqual(view(board.checks));
  }
});

test('pending checks list but never sweep; the round that ran sweeps once', () => {
  const policy = elanStagePolicy(workCanvasPolicy());
  const pending = foldStage([lines[0]] as never, policy, initialStage());
  expect([pending.review.map((c) => c.ok), pending.effects.filter((e) => e.kind === 'checks').length]).toEqual([[null, null], 0]);
  const ran = foldStage(lines as never, policy, initialStage());
  expect(ran.effects.filter((e) => e.kind === 'checks').map((e) => e.items?.map((i) => i.ok))).toEqual([[true, false]]);
});

test('the live-run lines (checks.declared · check.result · ELAN-STAGE-LIVE-RUN) fold into the same checklist on both screens', () => {
  const work = workCanvasPolicy();
  const policy = elanStagePolicy(work);
  const live = [
    { v: 1, seq: 1, at, organ: 'o', gen: 1, type: 'checks.declared', folder: '/f', checks: [{ id: 'c1', part: 'u1', kind: 'file', label: 'outline.md exists' }, { id: 'c2', part: 'u2', kind: 'judge', label: 'six slides' }] },
    { v: 1, seq: 2, at, organ: 'o', gen: 1, type: 'check.result', check: 'c1', part: 'u1', ok: true, detail: 'ok', label: 'outline.md exists' },
    { v: 1, seq: 3, at, organ: 'o', gen: 1, type: 'check.result', check: 'c2', part: 'u2', ok: false, detail: 'four slides', label: 'six slides' },
  ] as unknown as OrganEvent[];
  const stage = foldStage(live as never, policy, initialStage());
  const board = workBoard(live, work, new Date(at));
  const view = (l: readonly { id?: string; label: string; ok: boolean | null; detail?: string | null }[]) => l.map((c) => [c.id, c.label, c.ok, c.detail ?? null]);
  expect(view(stage.review)).toEqual([['c1', 'outline.md exists', true, 'ok'], ['c2', 'six slides', false, 'four slides']]);
  expect(view(board.checks)).toEqual(view(stage.review));
});
