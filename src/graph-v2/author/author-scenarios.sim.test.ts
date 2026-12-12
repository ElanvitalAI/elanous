// CANVAS-CHAT-AUTHOR — 대표 시나리오 ≥ 10 × 시드 3 (가짜 LLM 픽스처) → 검증 다섯 통과율 · 왕복 손실 0.
// 기대값 = fixtures/scenarios.expect.json (표가 바뀌면 이 파일이 같이 바뀌어야 한다).
import { afterAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_SCENARIOS, SEEDS, runAuthorScenario, scenarioTable, type ScenarioRow } from './scenarios.js';

const rows: ScenarioRow[] = [];
const expected = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'scenarios.expect.json'), 'utf8')) as { schema: 1; seeds: number; rows: ScenarioRow[] };

test('at least ten representative scenarios, three seeds each', () => {
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7 — «대표 시나리오 10개 이상»(대표 12-11 22:5x)
  expect(AUTHOR_SCENARIOS.length).toBeGreaterThanOrEqual(10);
  expect(expected.seeds).toBe(SEEDS.length);
  expect(expected.rows.map(row => row.id)).toEqual(AUTHOR_SCENARIOS.map(scenario => scenario.id));
});

for (const scenario of AUTHOR_SCENARIOS) {
  test(`chat → Weave: ${scenario.id} is applicable, shaped and lossless on every seed`, async () => {
    const runs = [];
    for (const seed of SEEDS) runs.push(await runAuthorScenario(scenario, seed));
    // seed 2 answers prose first: one retry, never more (E1).
    expect(runs.map(run => run.calls)).toEqual([1, 1, 2]);
    for (const run of runs) expect({ seed: run.seed, reasons: run.result.reasons, shape: run.shape }).toEqual({ seed: run.seed, reasons: [], shape: undefined });
    const row: ScenarioRow = { id: scenario.id, seeds: runs.length, applicable: runs.filter(run => run.applicable).length,
      fiveChecks: runs.filter(run => run.checksPassed === 5).length, shapeOk: runs.filter(run => !run.shape).length, lossless: runs.filter(run => run.lossless).length };
    rows.push(row);
    expect(row).toEqual(expected.rows.find(candidate => candidate.id === scenario.id)!);
  }, 300_000);
}

afterAll(() => { if (rows.length) console.log(`\n${scenarioTable(rows)}\n`); });
