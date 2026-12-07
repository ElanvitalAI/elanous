import { expect, test } from 'bun:test';
import { lintFlowKpi } from './flow-kpi.js';

test('rejects a stock KPI ahead of the flow KPI, an unwired board measure and a missing tick line', () => {
  expect(lintFlowKpi({
    address: 'COS',
    expected: 'stage_balance_breaches',
    declared: [
      { name: 'op_queue_depth', tier: 'info' },
      { name: 'stage_balance_breaches', tier: 'primary' },
    ],
    measure: null,
    tick: {},
  }).map(finding => finding.code)).toEqual(['flow-kpi-first', 'flow-kpi-measure', 'flow-kpi-tick']);
});

test('accepts a sole primary flow KPI, a measured board binding and a zero tick value', () => {
  expect(lintFlowKpi({
    address: 'TRAIN-MANAGER',
    expected: 'lands_per_hour',
    declared: [
      { name: 'lands_per_hour', tier: 'primary' },
      { name: 'hot_file_churn_refusals', tier: 'info' },
    ],
    measure: 'landsPerH',
    tick: { kpiLine: 'lands_per_hour 0 /h' },
  })).toEqual([]);
});
