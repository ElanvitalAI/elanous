// kit/ta-land — pack · class counts · ladder. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { cellIdForClass, parseTaLandPack, patternCounts, planTaLand, prescriptionFor, rateLine, type DeathRow, type TaLandPolicy } from './index.js';

const P: TaLandPolicy = { rateMin: 0.5, patternRepeat: 3, patternWindowH: 24, cellsPerDay: 2 };
const NOW = new Date('2026-11-30T06:00:00Z');
const PACK = parseTaLandPack(parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/ta-land.yaml'), 'utf8')));
const d = (id: string, cls: string, agoMin: number): DeathRow => ({ id, at: new Date(NOW.getTime() - agoMin * 60_000).toISOString(), kind: 'land-refused', ref: `pr:${id}`, cls });

describe('shipped pack', () => {
  test('first prefix match · catch-all · owner TC', () => {
    expect(prescriptionFor('land:stale-head', PACK)?.trigger).toBe('train-manager-agent');
    expect(prescriptionFor('land:pregate-red', PACK)?.trigger).toBe('run-doctor-agent');
    expect(prescriptionFor('run:self-implement:stall', PACK)?.trigger).toBe('run-supervisor-agent');
    expect(prescriptionFor('unclassified', PACK)?.trigger).toBe('autopsy-agent');
    expect(PACK.cell.owner).toBe('TC');
    expect(cellIdForClass('land:pregate-red', PACK)).toBe('TA-LAND-LAND-PREGATE-RED');
  });
  test('refused: no include · no owner · bad trigger id', () => {
    expect(() => parseTaLandPack({ prescriptions: [{ match: '*', trigger: 'x' }], cell: { owner: 'TC' } })).toThrow('include');
    expect(() => parseTaLandPack({ include: ['land:'], prescriptions: [{ match: '*', trigger: 'x' }], cell: {} })).toThrow('cell.owner');
    expect(() => parseTaLandPack({ include: ['land:'], prescriptions: [{ match: '*', trigger: 'Bad Id' }], cell: { owner: 'TC' } })).toThrow('prescriptions[0]');
  });
});

test('class counts: window · include/exclude · one row per death id', () => {
  const rows = [d('1', 'land:tsc', 10), d('1', 'land:tsc', 10), d('2', 'land:tsc', 60 * 25), d('3', 'run:natural-language-research:x', 5), d('4', 'pr:superseded', 5), d('5', 'run:harness:stall', 5)];
  expect([...patternCounts(rows, PACK, P, NOW)].map(([c, r]) => `${c}=${r.length}`)).toEqual(['land:tsc=1', 'run:harness:stall=1']);
});

test('ladder: prescribe once per episode · repeat → one cell (not when one exists · within the day budget) · gone → settle', () => {
  const counts = patternCounts([d('a', 'land:tsc', 1), d('b', 'land:tsc', 2), d('c', 'land:tsc', 3), d('e', 'land:stale-head', 1), d('f', 'land:stale-head', 2), d('g', 'land:stale-head', 3)], PACK, P, NOW);
  const steps = planTaLand(counts, [{ cls: 'run:gone', state: 'acting', prescribed: true, cell: null }], PACK, P, 0, c => (c === 'land:stale-head' ? 'AUTOPSY-LAND-STALE-HEAD' : null));
  expect(steps.map(s => `${s.action}:${s.cls}`)).toEqual(['prescribe:land:stale-head', 'prescribe:land:tsc', 'settle:run:gone', 'upstream-cell:land:tsc']);
  expect(planTaLand(counts, [{ cls: 'land:tsc', state: 'escalated', prescribed: true, cell: 'TA-LAND-LAND-TSC' }, { cls: 'land:stale-head', state: 'acting', prescribed: true, cell: null }], PACK, P, 0, () => 'X')).toEqual([]);
  expect(planTaLand(counts, [], PACK, P, 2, () => null).filter(s => s.action === 'upstream-cell')).toEqual([]);
});

test('rate line: unknown is never 0', () => {
  expect(rateLine({ launched: 10, landed: 3, landingRate: 0.3 }, P)).toBe('TA 착지율 30% (24h 착지 3 / 시작 10) · 목표 ≥ 50%');
  expect(rateLine({ launched: null, landed: 2, landingRate: null, reasons: { landingRate: 'launched unavailable: x' } }, P)).toBe('TA 착지율 모름 (launched unavailable: x) (24h 착지 2 / 시작 ?) · 목표 ≥ 50%');
});
