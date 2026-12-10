// ELAN-MISSING-ORGAN-TO-CELL (GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL ④ · 대표 12-09 09:2x): a gap any Elan's brain keeps naming becomes
// one board cell (fleet goal supply). RED before: registerNextMissingOrgan only took organ:dev-mission rows (GUARDIAN credential-renew
// named 49× on 12-09 → 0 cells · harvested from the fleet child's RED test of #44520).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { MissingOrganRow } from '../../../kit/elan-resident/contract.js';
import { missingOrganCellPolicyPath, parseMissingOrganCellPolicy, registerNextMissingOrgan, type MissingOrganBoard } from '../../../kit/elan-organ/dev-task.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';

const NOW = Date.parse('2026-12-09T01:00:00.000Z');
const policy = parseMissingOrganCellPolicy(readFileSync(missingOrganCellPolicyPath(), 'utf8'));
const row = (over: Partial<MissingOrganRow> = {}): MissingOrganRow => ({ at: '2026-12-09T00:00:00.000Z', agent: 'guardian', organ: 'credential-renew', kpi: 'subs_kpi_breached', why: 'codex-home team expired', source: 'brain', ...over });
const board = (open = 0): MissingOrganBoard & { cells: ChecklistAddInput[] } => {
  const cells: ChecklistAddInput[] = [];
  return { cells, has: id => cells.some(c => c.id === id), add: c => { cells.push(c); }, openWithPrefix: p => open + cells.filter(c => c.id.startsWith(p)).length };
};

test('the shipped policy parses (repeat 2 · brain only)', () => {
  expect(policy.repeatMin).toBe(2);
  expect(policy.sources).toEqual(['brain']);
});

test('repeated guardian missing organ becomes one cell owned by the guardian · the next tick does not duplicate it', () => {
  const b = board();
  const rows = [row(), row({ at: '2026-12-09T00:10:00.000Z' }), row({ at: '2026-12-09T00:20:00.000Z' })];
  const r = registerNextMissingOrgan(rows, b, policy, NOW);
  expect(r.status).toBe('registered');
  expect(b.cells).toHaveLength(1);
  expect(b.cells[0]!.id.startsWith('ELAN-GAP-GUARDIAN-')).toBe(true);
  expect(b.cells[0]!.dispatchKind).toBe('code');
  expect(b.cells[0]!.owner).toBe('GUARDIAN');
  expect(b.cells[0]!.source).toContain('3×');
  expect(registerNextMissingOrgan(rows, b, policy, NOW).status).toBe('idle');
  expect(b.cells).toHaveLength(1);
});

test('edges: once · outside the window · contract bookkeeping · non-brain source · per-Elan cap · no policy', () => {
  expect(registerNextMissingOrgan([row()], board(), policy, NOW).status).toBe('idle');
  expect(registerNextMissingOrgan([row({ at: '2026-12-01T00:00:00.000Z' }), row({ at: '2026-12-01T00:01:00.000Z' })], board(), policy, NOW).status).toBe('idle');
  expect(registerNextMissingOrgan([row({ organ: 'host_load_per_cpu:unassigned' }), row({ organ: 'host_load_per_cpu:unassigned' })], board(), policy, NOW).status).toBe('idle');
  expect(registerNextMissingOrgan([row({ source: 'outcome' }), row({ source: 'outcome' })], board(), policy, NOW).status).toBe('idle');
  expect(registerNextMissingOrgan([row(), row()], board(policy.openPerAgentMax), policy, NOW).status).toBe('idle');
  expect(registerNextMissingOrgan([row(), row()], board(), null, NOW).status).toBe('idle');
});

test('the dev-mission gap keeps its ELAN-DEV-GAP id (no change for the existing path)', () => {
  const b = board();
  const r = registerNextMissingOrgan([row({ agent: 'elan-dev-mission-3', organ: 'verb:verify', source: 'organ' })], b, policy, NOW);
  expect(r.status).toBe('registered');
  expect(b.cells[0]!.id.startsWith('ELAN-DEV-GAP-')).toBe(true);
});
