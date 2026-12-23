import { expect, test } from 'bun:test';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { loadFleetConductorPolicy } from '../fleet-conductor/graph-nodes.js';
import { buildRefillGoal, loadRefillPolicy } from './index.js';

test('both implementation goal authors require per-line scene evidence in the same PR', () => {
  const template = loadFleetConductorPolicy().templates.implement!;
  for (const phrase of ['same PR', 'already has a scene on main', 'one independent literal check for each done-when line', 'done-when line → scene check', 'remove the fix once']) {
    expect(template).toContain(phrase);
  }
  const cell = { id: 'TEST-CELL', title: 'Test', status: 'yellow', priority: 'P1', doneCriterion: 'first\nsecond' } as ChecklistItem;
  const goal = buildRefillGoal(cell, '0.4.25', { cell: cell.id, files: ['src/example.ts'], missing: [], confidence: 'high', why: 'test' }, loadRefillPolicy()).goal;
  for (const phrase of ['같은 PR의 장면', '이미 main에 있으면', '완료 조건 줄마다', '완료 조건 줄 → 장면의 확인', '고침을 빼고']) {
    expect(goal).toContain(phrase);
  }
});
