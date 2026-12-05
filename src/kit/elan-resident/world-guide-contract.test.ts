import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardianDef } from '../../guardian-agent/def.js';
import { contractKpiReadings } from '../../loop-agent/v3/listed.js';
import { evaluateContract, unobservable } from './contract.js';

const now = Date.parse('2026-12-03T08:00:00Z');
let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'guide-contract-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function verdict() {
  const kpi = guardianDef({ fresh: true }).compiled!.kpis.find(k => k.name === 'world_guide_age_min')!;
  const [reading] = contractKpiReadings([kpi], home, now, 60);
  const result = evaluateContract({ organs: {} }, { kpis: [reading!], acts: [], available: new Set(), declined: {}, brainMissing: [], excluded: {} });
  return { reading: reading!.reading, defects: result.defects, records: result.records };
}
function snapshot(ageMin: number | null, at: string) {
  writeFileSync(join(home, 'world-guide.json'), JSON.stringify({ ageMin, at }));
}

test('required world-guide source failures are typed and counted', () => {
  expect(verdict()).toEqual({ reading: { kind: 'unobservable', reason: 'world-guide.json 없음' }, defects: 1, records: [{ kind: 'unobservable', kpi: 'world_guide_age_min', reason: 'world-guide.json 없음' }] });
  snapshot(1000000, '2026-12-03T08:00:00.000Z');
  expect(verdict()).toEqual({ reading: { kind: 'unobservable', reason: 'world-guide.json: sentinel ageMin 1000000 (마지막 정상 스냅샷 없음)' }, defects: 1, records: [{ kind: 'unobservable', kpi: 'world_guide_age_min', reason: 'world-guide.json: sentinel ageMin 1000000 (마지막 정상 스냅샷 없음)' }] });
  snapshot(0, '2026-12-03T06:30:00.000Z');
  expect(verdict()).toEqual({ reading: { kind: 'unobservable', reason: 'stale: world-guide.json 90m old > 60m' }, defects: 1, records: [{ kind: 'unobservable', kpi: 'world_guide_age_min', reason: 'stale: world-guide.json 90m old > 60m' }] });
  snapshot(null, '2026-12-03T08:00:00.000Z');
  expect(verdict().defects).toBe(1);
  snapshot(0, '2026-12-03T08:00:00.000Z');
  expect(verdict()).toEqual({ reading: { kind: 'value', value: 0 }, defects: 0, records: [] });
});

test('reasoned unknown from other sources remains non-defective', () => {
  const v = evaluateContract({ organs: {} }, { kpis: [{ name: 'review_slot_wait_p50', dir: 'at_most', target: 2, reading: unobservable('stage-slots.json 없음') }], acts: [], available: new Set(), declined: {}, brainMissing: [], excluded: {} });
  expect(v.defects).toBe(0);
  expect(v.records).toEqual([{ kind: 'unobservable', kpi: 'review_slot_wait_p50', reason: 'stage-slots.json 없음' }]);
});
