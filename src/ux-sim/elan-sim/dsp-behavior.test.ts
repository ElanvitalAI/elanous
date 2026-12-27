import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { lintBehavior, matchBehavior } from './behavior.js';
import { defaultScenes, runElanSimFile } from './run.js';

test('DSP behavior table is linted and its three rows are asserted on real ticks', async () => {
  const table = lintBehavior(readFileSync('graphs/loop-agents/dsp/behavior.yaml', 'utf8'), 'dsp');
  expect([...table.keys()]).toEqual(expect.arrayContaining(['idle-hand-assign', 'queue-low-refill', 'kpi-ok-quiet']));
  const scenes = defaultScenes('dsp').filter(file => file.endsWith('/DSP-NO-IDLE-ASSIGN.yaml') || file.endsWith('/DSP-IDLE-HAND-ASSIGN.yaml'));
  expect(scenes).toHaveLength(2);
  const results = await Promise.all(scenes.map(file => runElanSimFile(file, 'dsp')));
  expect(results.map(result => result.receipt?.verdict)).toEqual(['pass', 'pass']);
  expect(results.flatMap(result => result.receipt!.expect.filter(row => row.expect.kind === 'behavior' && row.pass).map(row => row.expect.row)))
    .toEqual(['kpi-ok-quiet', 'idle-hand-assign', 'queue-low-refill']);
  const tick = results[1]!.receipt!.ticks[0]!;
  const row = { tick: 1, kind: 'behavior' as const, row: 'queue-low-refill' };
  expect(matchBehavior(row, table, tick, undefined, { ready_cells: 15 }).pass).toBe(false);
  expect(matchBehavior(row, table, tick, undefined, { ready_cells: 14 }).pass).toBe(true);
  expect(matchBehavior(row, table, tick, undefined, { ready_cells: null }).why).toContain('미정');
  expect(matchBehavior(row, table, tick, undefined).why).toContain('미정');

  // KPI expectations count acted events, not the separate action projection.
  const kpiTable = lintBehavior(`apiVersion: elanous.dev/elan-behavior/v1\nagent: dsp\nrows:\n  - id: kpi-count\n    when: { kpi: ready, below_target: false }\n    expect: { acts_at_least: 1, acts_at_most: 1 }\n`, 'dsp');
  const kpiRow = { tick: 1, kind: 'behavior' as const, row: 'kpi-count' };
  const kpiTick = { ...tick, kpi: { ...tick.kpi, name: 'ready', ok: true }, actions: [], events: [{ tick: 1, kind: 'acted' as const, row: 'assign', detail: 'assigned' }] };
  expect(matchBehavior(kpiRow, kpiTable, kpiTick, undefined).pass).toBe(true);
  expect(matchBehavior(kpiRow, kpiTable, { ...kpiTick, events: [] }, undefined).pass).toBe(false);
});

test('behavior fact predicates reject invalid or contradictory bounds', () => {
  const table = (bounds: string) => `apiVersion: elanous.dev/elan-behavior/v1\nagent: dsp\nrows:\n  - id: x\n    when: { facts: { ready_cells: ${bounds} } }\n    expect: { action: assign, acts_at_least: 1 }\n`;
  for (const bounds of ['{}', '{ min: -1 }', '{ min: 2, max: 1 }', '{ max: unknown }', '{ below: 15 }']) {
    expect(() => lintBehavior(table(bounds), 'dsp')).toThrow();
  }
});
