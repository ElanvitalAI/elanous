// ACCEL-PIN-NO-SHORTEN — OP pins ACCEL until 2027-02-28 (December 20 request) · the GUARDIAN KPI-TARGET-CAPACITY tick must not cut it to a
// 98-minute window (12-20 · 12-21 recurrence). Temp state root per test · the shipped graphs/policies/op-phase.yaml · literal times.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideSet } from './index.js';
import { appendRow, liveActive, liveFastFromPhase, livePhasePolicy, readRows, standingTargets } from './live.js';
import { fastLeftMin, loadKpiCapacityPolicy, longerFast, type CapacityFacts } from '../../res-graphs/kpi-capacity.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'accel-pin-')); dirs.push(d); return d; };

const T0 = new Date('2026-12-21T01:00:00.000Z');
const PIN = '2027-02-28T14:59:00.000Z';
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);

/** One `eln pulse fast --for <min>m --by <by>` / `eln phase set ACCEL --until` as the CLIs run it (decideSet → locked append). */
function reopen(root: string, by: string, untilMs: number | null, now: Date, land?: number): string {
  const policy = livePhasePolicy();
  const r = decideSet({ phase: 'ACCEL', budgets: {}, untilMs, by, why: by === 'OP' ? 'February hold' : 'KPI-TARGET-CAPACITY', ...(land === undefined ? {} : { land }) }, policy, standingTargets(), {}, now);
  if (!r.ok) throw new Error(r.error);
  return appendRow(root, r.row, 'renew').by === by ? 'written' : 'kept';
}

test('OP February pin → GUARDIAN 98m renew is ignored · until, by and why unchanged', () => {
  const root = tmp();
  expect(reopen(root, 'OP', Date.parse(PIN), T0)).toBe('written');
  const line = reopen(root, 'GUARDIAN', at(30 + 98).getTime(), at(30));
  expect(line).toBe('kept');
  expect(readRows(root).filter(r => r.type === 'desired')).toHaveLength(1);
  const { active } = liveActive(root, at(31).getTime());
  expect(active.phase).toBe('ACCEL');
  expect(active.until).toBe(PIN);
  expect(active.by).toBe('OP');
  expect(active.why).toBe('February hold');
});

test('kpi-capacity facts.fast reads the phase pin · no renew while February is left', () => {
  const root = tmp();
  reopen(root, 'OP', Date.parse(PIN), T0);
  const now = at(30);
  const fast = longerFast(null, liveFastFromPhase(root, now.getTime()));
  expect(fast?.until).toBe(PIN);
  const left = fastLeftMin({ fast } as CapacityFacts, now);
  expect(left).toBeGreaterThan(loadKpiCapacityPolicy().levers.accelerate.renewLeftMin);
  // the later of the two sources wins either way round
  expect(longerFast({ until: at(98).toISOString(), by: 'GUARDIAN' }, { until: PIN, by: 'OP·ACCEL' })?.until).toBe(PIN);
  expect(longerFast({ until: PIN, by: 'OP' }, { until: at(98).toISOString(), by: 'GUARDIAN·ACCEL' })?.until).toBe(PIN);
});

test('a GUARDIAN-only short window still renews as before', () => {
  const root = tmp();
  expect(reopen(root, 'GUARDIAN', at(98).getTime(), T0)).toBe('written');
  expect(reopen(root, 'GUARDIAN', at(90 + 98).getTime(), at(90))).toBe('written');
  expect(liveActive(root, at(91).getTime()).active.until).toBe(at(188).toISOString());
});

test('the decider re-setting ACCEL shorter keeps its new targets on the longer until', () => {
  const root = tmp();
  reopen(root, 'OP', Date.parse(PIN), T0);
  expect(reopen(root, 'OP', at(120).getTime(), at(10), 40)).toBe('written');
  const { active } = liveActive(root, at(11).getTime());
  expect(active.until).toBe(PIN);
  expect(active.targets.landsPerHour).toBe(40);
});

test('a different phase or no open row is not a renewal — written as asked', () => {
  const root = tmp();
  const r = decideSet({ phase: 'SURGE', budgets: {}, by: 'OP', why: 'switch' }, livePhasePolicy(), standingTargets(), {}, T0);
  if (!r.ok) throw new Error(r.error);
  appendRow(root, r.row);
  reopen(root, 'GUARDIAN', at(98).getTime(), at(1));
  expect(liveActive(root, at(2).getTime()).active.until).toBe(at(98).toISOString());
});
