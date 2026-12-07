import { expect, test } from 'bun:test';
import { buildOrgChart, loadOrgPolicy, renderOrgChart } from './org-chart.js';

test('projects registry rows using authority, and diagnoses document cells and missing bodies', () => {
  const policy = loadOrgPolicy();
  const rows = [
    { id: 'seat:one', kind: 'seat', authority: 'coordinator', active: true },
    { id: 'loop:one', kind: 'loop', authority: 'hand', active: false, definitionId: 'one', l0: 'seat:one' },
  ] as const;
  const chart = buildOrgChart({ rows, definitions: ['one', 'missing'] }, policy,
    '<!-- org-cell: seat:one -->\n<!-- org-cell: absent -->');
  expect(chart.cells).toEqual([
    { ...rows[0], level: 'L0', color: 'green', allowedActions: policy.coordinator.allowedActions },
    { ...rows[1], level: 'L3', color: 'gray', allowedActions: policy.hand.allowedActions },
  ]);
  expect(chart.diagnostics).toEqual([
    { severity: 'RED', code: 'unregistered-cell', id: 'absent' },
    { severity: 'RED', code: 'bodyless-definition', id: 'missing' },
  ]);
});

test('generated document markers round trip in registry order independent of source order', () => {
  const policy = loadOrgPolicy();
  const snapshot = {
    rows: [
      { id: 'night', kind: 'seat', authority: 'hand', active: false },
      { id: 'day', kind: 'loop', authority: 'coordinator', active: true, definitionId: 'day' },
    ],
    definitions: ['day'],
  } as const;
  const chart = buildOrgChart(snapshot, policy);
  expect(chart.cells.map(({ id }) => id)).toEqual(['day', 'night']);
  const document = renderOrgChart(chart);
  expect(buildOrgChart(snapshot, policy, document)).toEqual(chart);
  expect(buildOrgChart(snapshot, policy, document + '\n<!-- org-cell: day -->').diagnostics)
    .toEqual([{ severity: 'RED', code: 'duplicate-cell', id: 'day' }]);
});
