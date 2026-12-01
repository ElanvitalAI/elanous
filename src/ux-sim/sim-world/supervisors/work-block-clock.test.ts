// WORK-BLOCK-CLOCK sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-supervisors.yaml runs the
// same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-block-clock.js';
import { blockClockStage, blockKindRefusal, legacyPullPolicy, parsePullPolicy } from '../../../kit/work-pull/index.js';
import { buildResumeBlockRow, projectBlockQuestions, summarizeBlockQuestions } from '../../../kit/work-pull/block-question.js';
import type { CellBlockRow } from '../../../steward/space/cell-block.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SUP-WORK-BLOCK-CLOCK · seeds 1–5 green', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-work-block-clock-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'SUP-WORK-BLOCK-CLOCK', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-WORK-BLOCK-CLOCK']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = (events.find((e) => e.kind === 'work-block-clock')?.data as { rows: Array<{ seed: number }> }).rows;
  expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
});

test('block clock stages (literal minutes)', () => {
  const clock = { answerMin: 45, escalateMin: 65, releaseMin: 90, escalateTo: 'OP', escalateLadder: ['OP'], sender: 'BLOCK-CLOCK' };
  const at = '2026-11-29T00:00:00.000Z';
  const t = (min: number) => Date.parse(at) + min * 60_000;
  expect([44, 45, 89, 90].map((m) => blockClockStage(at, t(m), false, clock))).toEqual(['fresh', 'unanswered', 'unanswered', 'released']);
  expect(blockClockStage(at, t(500), true, clock)).toBe('fresh');
  expect(blockClockStage(at, t(500), false, null)).toBe('fresh');
  expect(blockClockStage('not a time', t(500), false, clock)).toBe('fresh');
});

test('block kind policy: shipped shape parses · refused kinds guide to work release · legacy has none', () => {
  const p = parsePullPolicy(`version: 1
coordinator_depths: [1, 2]
order: { priorities: [P0] }
writer: { lease_min: 45, progress: [claim] }
block:
  resolve_on: [reply-to]
  clock: { answer_min: 45, escalate_min: 65, release_min: 90, escalate_to: op, sender: block-clock }
  kinds: [question, wip-return]
  refuse_kinds: [wip-return]
  default_kind: question
`);
  expect(p.blockClock).toEqual({ answerMin: 45, escalateMin: 65, releaseMin: 90, escalateTo: 'OP', escalateLadder: ['OP'], sender: 'BLOCK-CLOCK' });
  expect(blockKindRefusal('question', 'C-1', p)).toBeUndefined();
  expect(blockKindRefusal('wip-return', 'C-1', p)).toContain('eln work release C-1');
  expect(blockKindRefusal('later', 'C-1', p)).toBe('work block: unknown --kind later (kinds: question · wip-return)');
  expect(() => parsePullPolicy(`version: 1
coordinator_depths: [1]
order: { priorities: [P0] }
writer: { lease_min: 45, progress: [claim] }
block: { resolve_on: [reply-to], clock: { answer_min: 90, escalate_min: 65, release_min: 45, escalate_to: OP, sender: X } }
`)).toThrow('answer_min ≤ escalate_min ≤ release_min');
  const legacy = legacyPullPolicy();
  expect([legacy.blockClock, legacy.blockKinds, blockKindRefusal('wip-return', 'C-1', legacy)]).toEqual([null, [], undefined]);
});

test('QA-BLOCK-QUESTION-STRUCTURED: distinct states, structured fields, legacy unknown fallback', () => {
  const rows: CellBlockRow[] = [
    { op: 'block', at: '2026-12-01T01:00:00Z', version: '0.4.2', cell: 'C-UNANS', by: 'WORKER-1', on: 'COORD-1', cause: 'spec-ambiguity', dependsOn: 'cell:SPEC-1', decisionOwner: 'COORD-1' },
    { op: 'block', at: '2026-12-01T01:00:00Z', version: '0.4.2', cell: 'C-ANS', by: 'WORKER-2', on: 'COORD-2', cause: 'receipt-verdict', dependsOn: 'pr:41200', decisionOwner: 'COORD-2' },
    buildResumeBlockRow(
      { version: '0.4.2', cell: 'C-ANS', on: 'COORD-2', cause: 'receipt-verdict', dependsOn: 'pr:41200', decisionOwner: 'COORD-2' },
      { at: '2026-12-01T02:00:00Z', by: 'BLOCK-CLOCK', reason: 'answered-close', closeStatus: 'closed-answered' },
    ),
    { op: 'block', at: '2026-12-01T01:00:00Z', version: '0.4.2', cell: 'C-NOANS', by: 'WORKER-3', on: 'COORD-3', cause: 'dependency-wait', dependsOn: 'cell:DEP-1', decisionOwner: 'COORD-3' },
    buildResumeBlockRow(
      { version: '0.4.2', cell: 'C-NOANS', on: 'COORD-3', cause: 'dependency-wait', dependsOn: 'cell:DEP-1', decisionOwner: 'COORD-3' },
      { at: '2026-12-01T02:30:00Z', by: 'BLOCK-CLOCK', reason: 'clock-release', closeStatus: 'closed-unanswered' },
    ),
    { op: 'block', at: '2026-12-01T01:10:00Z', version: '0.4.2', cell: 'C-LEGACY', by: 'WORKER-4', on: 'COORD-1', reason: 'old shape' },
  ];
  const views = projectBlockQuestions(rows, { version: '0.4.2' });
  const byCell = new Map(views.map((v) => [v.cell, v] as const));
  expect(byCell.get('C-UNANS')).toMatchObject({ state: 'unanswered', cause: 'spec-ambiguity', dependsOn: 'cell:SPEC-1', decisionOwner: 'COORD-1' });
  expect(byCell.get('C-ANS')).toMatchObject({ state: 'closed-answered', cause: 'receipt-verdict', dependsOn: 'pr:41200', decisionOwner: 'COORD-2' });
  expect(byCell.get('C-NOANS')).toMatchObject({ state: 'closed-unanswered', cause: 'dependency-wait', dependsOn: 'cell:DEP-1', decisionOwner: 'COORD-3' });
  expect(byCell.get('C-LEGACY')).toMatchObject({ state: 'unanswered', cause: 'unknown', dependsOn: 'unknown', decisionOwner: 'unknown' });
  const summary = summarizeBlockQuestions(rows, { version: '0.4.2' });
  expect(summary.byState).toEqual({ unanswered: 2, 'closed-answered': 1, 'closed-unanswered': 1, unknown: 0 });
});
