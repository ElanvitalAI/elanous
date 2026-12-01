import { describe, expect, test } from 'bun:test';
import { actualRow, alertRow, doctorAlerts, dspPredict, hitRate, hotRecords, landRow, matchRecordCell, reviewForecast, type HotRow } from './hot-record.js';

const NOW = new Date('2026-12-01T06:00:00.000Z');
const REG = 'src/ux-sim/worlds/expect/supervisors.json';
const CODE = 'src/tui/entry.ts';
const HOT = [REG, CODE];

function claim(rows: HotRow[], cell: string, seat: string, paths: string[]): string | null {
  const p = dspPredict(rows, { cell, seat, cellPaths: paths, hot: HOT, registries: [REG] }, NOW);
  if (p) rows.push(p.row);
  return p?.line ?? null;
}

describe('hot-record — DSP prediction', () => {
  test('registry file → auto-merge line · no hot file → no record', () => {
    const rows: HotRow[] = [];
    expect(claim(rows, 'CELL-A', 'HAND-01', [REG, 'src/a.ts'])).toBe(`핫파일: ${REG} · ${REG} 는 등록부형이라 자동 병합됨(키 추가만 · 같은 키 다른 값은 재작업)`);
    expect(claim(rows, 'CELL-Z', 'HAND-09', ['src/z.ts'])).toBeNull();
    expect(rows.length).toBe(1);
  });
  test('a non-registry hot file another in-flight PR touches → semantic risk · land after that PR', () => {
    const rows: HotRow[] = [];
    claim(rows, 'CELL-A', 'HAND-01', [CODE]);
    rows.push(actualRow(rows, 'CELL-A', 501, [CODE], HOT, [REG], NOW)!);
    expect(claim(rows, 'CELL-B', 'HAND-02', [CODE])).toBe(`핫파일: ${CODE} · 의미 충돌 위험 ${CODE} → 먼저 착지할 PR #501 뒤로`);
  });
});

describe('hot-record — RUN-DOCTOR · REVIEW · land', () => {
  const world = (): HotRow[] => {
    const rows: HotRow[] = [];
    claim(rows, 'CELL-A', 'HAND-01', [REG]); claim(rows, 'CELL-B', 'HAND-02', [REG]); claim(rows, 'CELL-C', 'HAND-03', [REG]);
    rows.push(actualRow(rows, 'CELL-A', 101, [REG, 'src/a.ts'], HOT, [REG], NOW)!);
    rows.push(actualRow(rows, 'CELL-B', 102, [REG], HOT, [REG], NOW)!);
    rows.push(actualRow(rows, 'CELL-C', 103, [REG], HOT, [REG], NOW)!);
    return rows;
  };
  test('one line per later hand naming the earlier PRs · the lead is never told · once per cell', () => {
    const rows = world();
    const a = doctorAlerts(rows);
    expect(a.map(x => [x.cell, x.seat, x.lead])).toEqual([['CELL-B', 'HAND-02', 101], ['CELL-C', 'HAND-03', 101]]);
    expect(a[1]!.line).toBe(`[런닥터 · 겹침] ${REG} — 등록부는 추가만(기존 키 값 바꾸지 않기) · #101 · #102 먼저 착지 예정 · 착지 전 origin/main 병합`);
    for (const x of a) rows.push(alertRow(x, NOW));
    expect(doctorAlerts(rows)).toEqual([]);
  });
  test('review forecast compares only with earlier PRs · semantic = one finding', () => {
    const rows = world();
    const verdict = (mine: number) => (_: string, other: number) => (mine === 103 && other === 102 ? 'semantic' as const : 'auto' as const);
    const f101 = reviewForecast(rows, 101, verdict(101), NOW)!; const f102 = reviewForecast(rows, 102, verdict(102), NOW)!; const f103 = reviewForecast(rows, 103, verdict(103), NOW)!;
    expect([f101.forecast, f102.forecast, f103.forecast]).toEqual(['auto', 'auto', 'semantic']);
    expect(f103.finding).toBe(`smart-merge 예상: semantic — ${REG} 의 같은 키를 #102 와 다른 값으로 바꾼다 · 키를 바꾸거나 #102 착지 뒤 그 값 위에서 고친다`);
    rows.push(f101.row, f102.row, f103.row);
    rows.push(landRow(rows, 101, 'landed', NOW)!, landRow(rows, 102, 'auto-merged', NOW)!, landRow(rows, 102, 'landed', NOW)!, landRow(rows, 103, 'semantic-conflict', NOW)!);
    expect(hitRate(rows).line).toBe('겹침 기록 3 · 예측 파일 적중 100%(3/3) · smart-merge 예상 적중 100%(3/3)');
    expect(hotRecords(rows).get('CELL-C')!.closed).toBe(false);
  });
  test('a PR finds its record by the cell id in title / branch (word-bounded)', () => {
    const rows = world().slice(0, 3);
    expect(matchRecordCell(rows, { number: 7, title: 'feat: CELL-B registry', headRef: 'x' })).toBe('CELL-B');
    expect(matchRecordCell(rows, { number: 8, title: 'feat: CELL-BX', headRef: 'x' })).toBeNull();
  });
});
