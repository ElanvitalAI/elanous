// ELAN-SINGLE-VS-ORGAN-KPI — the same missions as one dev-mission Elan (body = the harness graph) and as an organ (one Elan per part
// ⊕ the captain's aggregate@1). Expectations are literals (rule 11 — never read back from the catalogs or the module): a product
// change that moves a number flips its row on purpose, and the escalation policy's `justified:` must follow the measurement.
import { beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { abTable, measuredJustified, runSingleVsOrgan, type MissionAb } from './elan-single-vs-organ.js';

let rows: MissionAb[] = [];
beforeAll(async () => { rows = await runSingleVsOrgan(); }, 600_000);

// mission → [single wall, single calls, organ wall, organ calls, organ parts, aggregate rounds, rule choice, organ better]
const EXPECTED: Record<string, [number, number, number, number, number, number, string, boolean]> = {
  'M-fed': [157, 109, 83, 116, 3, 1, 'form-organ', true],
  'M-mac-solo': [157, 109, 83, 116, 3, 1, 'form-organ', true],
  'M-win-wsl': [193, 109, 101, 116, 3, 1, 'form-organ', true],
  'M-enterprise': [186, 131, 112, 182, 3, 1, 'form-organ', true],
  'M-offline-brain': [157, 109, 83, 116, 3, 1, 'form-organ', true],
  'M-no-github-token': [181, 129, 107, 176, 3, 1, 'form-organ', true],
  'M-flaky-net': [207, 149, 108, 156, 3, 1, 'form-organ', true],
  'M-low-mem': [157, 109, 118, 132, 3, 1, 'stay-single', false],
  'M-unknown-fact': [158, 110, 84, 119, 3, 1, 'form-organ', true],
  'M-real-elan-sibling-climb': [33, 25, 37, 30, 1, 1, 'stay-single', false],
  'M-real-elan-transient-retry': [33, 25, 37, 30, 1, 1, 'stay-single', false],
  'M-hidden-overlap': [97, 73, 72, 107, 3, 2, 'form-organ', false],
};

test('every mission: both arms finish every unit with 0 hints (one Elan with the harness body is enough to finish)', () => {
  expect(rows.map(r => r.mission)).toEqual(Object.keys(EXPECTED));
  for (const r of rows) {
    expect([r.mission, r.single.completed, r.single.hints]).toEqual([r.mission, true, []]);
    expect([r.mission, r.organ.completed, r.organ.hints]).toEqual([r.mission, true, []]);
  }
});

test('the A/B numbers per mission (literal) — the KPI «organ better than single?»', () => {
  const got: Record<string, unknown> = Object.fromEntries(rows.map((r): [string, unknown] => [r.mission, [r.single.wall, r.single.calls, r.organ.wall, r.organ.calls, r.organ.parts, r.organ.aggregate?.rounds ?? 0, r.escalation.choice, r.organBetter]]));
  expect(got).toEqual(EXPECTED);
  expect(rows.filter(r => r.organBetter).length).toBe(8);
});

test('what the body did by itself, inside the harness graph (autopsy routes · asks the world answered once)', () => {
  const t = Object.fromEntries(rows.map(r => [r.mission, r]));
  expect(t['M-flaky-net']!.single.autopsies).toEqual(['si → recover', 'si → recover', 'land → land-repair', 'land → land-repair', 'land → land-repair', 'land → land-repair']);
  // Missing locations are signalled before body entry; the world answers before any si attempt.
  expect([t['M-unknown-fact']!.single.asks, t['M-unknown-fact']!.organ.asks]).toEqual([1, 3]);
  expect(t['M-unknown-fact']!.single.autopsies).toEqual(['land → land-repair', 'land → land-repair', 'land → land-repair', 'land → land-repair']);
  expect([t['M-enterprise']!.single.asks, t['M-enterprise']!.organ.asks]).toEqual([1, 3]);
  expect([t['M-no-github-token']!.single.asks, t['M-no-github-token']!.organ.asks]).toEqual([1, 3]);
});

test('the captain aggregates: a hidden shared file is a conflict → the later part re-runs serialized → consistent', () => {
  const h = rows.find(r => r.mission === 'M-hidden-overlap')!.organ.aggregate!;
  expect(h).toEqual({ outcome: 'done', rounds: 2, reruns: ['part-2'], checks: ['all-parts-done:ok', 'units-covered:ok', 'no-file-overlap:ok', 'same-base:ok'] });
});

test('the escalation rule follows the measurement: justified = parallel only · precision 8 of 9 formed', () => {
  expect(measuredJustified(rows)).toEqual({ parallel: true, skills: false, stall: false });
  const formed = rows.filter(r => r.escalation.choice === 'form-organ');
  expect([formed.length, formed.filter(r => r.organBetter).length]).toEqual([9, 8]);
  expect(rows.find(r => r.mission === 'M-fed')!.escalation.parts).toEqual([['41876', '41877'], ['41878'], ['41879']]);
  expect(rows.find(r => r.mission === 'M-real-elan-sibling-climb')!.escalation.path).toBe('no-trigger');
  expect(abTable(rows).split('\n').at(-1)).toBe('| **sum** | 12 | done 12 · hf 12 · 1716m · 1187c · f43 | done 12 · hf 12 · 1025m · 1396c · f53 | | formed 9 | organ better 8/12 |');
});

test('ELAN-SINGLE-VS-ORGAN passes through the kernel on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-elan-ab-'));
  try {
    const result = await runSimWorlds({ worldId: 'worker', seed: 1, engine: 'both', only: 'ELAN-SINGLE-VS-ORGAN', stateRoot: root, runId: 'elan-ab-1', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual(['ELAN-SINGLE-VS-ORGAN@graph:pass', 'ELAN-SINGLE-VS-ORGAN@legacy:pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 600_000);
