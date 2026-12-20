import { describe, expect, test } from 'bun:test';
import { loadPipelineCheckPolicy, PIPELINE_CHECK_POLICY } from './index.js';
import { ownerContract } from './owner-contract.js';

const policy = loadPipelineCheckPolicy(PIPELINE_CHECK_POLICY, d => d);
const at = '2026-12-11T03:00:00.000Z';
const nowMs = Date.parse(at) + 5 * 60_000;

describe('owner contract from pipeline-check.yaml', () => {
  test('DSP holds the supply lines · a broken line is a contract-breach cause', () => {
    const c = ownerContract(policy, { at, measures: { conductor_feature_queue: 7, idle_hands: 0, idle_hosts: 4 } }, 'dsp', nowMs)!;
    const supply = policy.stages.find(s => s.stage === 'supply')!;
    expect(c.rows.map(r => r.kpi.name)).toEqual(supply.checks.map(x => `contract:supply.${x.measure}`));
    // PIPELINE-SUPPLY-REFILL-15: queue 7 is under the 대표 floor 15 — both lines broken
    expect(c.rows.map(r => r.breached)).toEqual([true, false, true]);
    expect(c.breaches).toHaveLength(2);
    expect(c.breaches.some(b => b.startsWith('contract-breach: 계약 위반 — supply 단계 idle_hosts 4'))).toBe(true);
  });
  test('a stale or absent reading is unobservable, never a breach', () => {
    const stale = ownerContract(policy, { at, measures: { conductor_feature_queue: 0, idle_hosts: 9 } }, 'DSP', Date.parse(at) + (policy.kpiLine.staleMin + 1) * 60_000)!;
    expect(stale.rows.every(r => r.breached === null && r.kpi.reading?.kind === 'unobservable')).toBe(true);
    expect(stale.breaches).toEqual([]);
    const none = ownerContract(policy, null, 'DSP', nowMs, 'absent')!;
    expect(none.rows.every(r => r.kpi.reading?.kind === 'unobservable')).toBe(true);
  });
  test('an address that holds no stage gets no rows', () => {
    expect(ownerContract(policy, { at, measures: {} }, 'MK', nowMs)).toBeNull();
  });
});
