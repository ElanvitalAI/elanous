// PHASE-TARGET-CARRY-GREENS — 12-18 20:45 GUARDIAN 11:15Z re-open (KPI-TARGET-CAPACITY) carried the decider's lands 50 but overwrote
// the 대표 greens 30 with the standing 10: the decider's newest row that named only `--land` also stored the standing greens, and the
// carry read that row whole. Every target key now carries from the decider's newest row that NAMED it. Expectations are literals.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTestStateRoot } from '../../nexus/paths.js';
import { decideSet, deciderTargets, type DesiredRow, type PhaseRow } from './index.js';
import { appendRow, liveActive, liveCaps, liveDeciderTargets, livePhasePolicy, readRows, standingTargets } from './live.js';

const T0 = Date.parse('2026-12-18T06:00:00.000Z');
const MS_PER_MINUTE = 60_000; // not-policy: unit conversion
let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'phase-carry-greens-')); setTestStateRoot(root); });
afterEach(() => { setTestStateRoot(null); rmSync(root, { recursive: true, force: true }); });

const put = (by: string, atMin: number, extra: { land?: number; green?: number; phase?: string } = {}): DesiredRow => {
  const policy = livePhasePolicy(); const now = new Date(T0 + atMin * MS_PER_MINUTE);
  const r = decideSet({ phase: extra.phase ?? 'ACCEL', ...(extra.land === undefined ? {} : { land: extra.land }), ...(extra.green === undefined ? {} : { green: extra.green }),
    budgets: {}, untilMs: now.getTime() + 120 * MS_PER_MINUTE, by, why: by === 'OP' ? 'OP decision' : 'KPI-TARGET-CAPACITY' }, policy, standingTargets(), liveCaps(policy), now, liveDeciderTargets(root));
  if (!r.ok) throw new Error(r.error);
  const stored = appendRow(root, r.row);
  if (stored.type !== 'desired') throw new Error('expected desired row');
  return stored;
};

describe('PHASE-TARGET-CARRY-GREENS — every target key carries from the decider row that named it', () => {
  test('REPLAY 12-18: land 50 + green 30, later land-only OP row, GUARDIAN re-open keeps green 30', () => {
    put('OP', 0, { land: 50, green: 30 });
    const land = put('OP', 30, { land: 50 }); // names only land; the current green stays in force
    expect(land.targets.greensPerHour).toBe(30);
    expect(liveDeciderTargets(root)).toEqual({ landsPerHour: 50, greensPerHour: 30 });
    const g = put('GUARDIAN', 75);
    expect(g.targets).toEqual({ landsPerHour: 50, greensPerHour: 30 });
    expect(liveActive(root, T0 + 80 * MS_PER_MINUTE, { write: false }).active.targets).toEqual({ landsPerHour: 50, greensPerHour: 30 });
  });

  test('a later explicit key wins per key · the newest land and the newest green may come from different rows', () => {
    put('OP', 0, { land: 30, green: 20 });
    put('OP', 10, { green: 40 });
    expect(liveDeciderTargets(root)).toEqual({ landsPerHour: 30, greensPerHour: 40 });
    put('OP', 20, { land: 45 });
    expect(put('GUARDIAN', 30).targets).toEqual({ landsPerHour: 45, greensPerHour: 40 });
  });

  test('an explicit value equal to the standing number still counts as named (the decider chose it)', () => {
    put('OP', 0, { land: 30, green: 25 });
    put('OP', 10, { land: 30, green: 10 }); // standing greens spelled out on purpose
    expect(liveDeciderTargets(root)).toEqual({ landsPerHour: 30, greensPerHour: 10 });
  });

  test('legacy rows (no `targetKeys`): the newest one counts whole, also when its number is the standing one', () => {
    const policy = livePhasePolicy(); const st = standingTargets();
    const row = (id: string, atMin: number, land: number, green: number): DesiredRow => ({ v: 1, id, type: 'desired', at: new Date(T0 + atMin * MS_PER_MINUTE).toISOString(), by: 'OP', why: 'legacy',
      phase: 'ACCEL', targets: { landsPerHour: land, greensPerHour: green }, budgets: {}, until: null, expiresAt: null, decision: 'approved' });
    const rows: PhaseRow[] = [row('d1', 0, 13, 9), row('d2', 10, st.landsPerHour, 20)];
    expect(deciderTargets(rows, policy)).toEqual({ landsPerHour: 50, greensPerHour: 20 });
  });

  test('the newest legacy decision survives the locked automatic renewal write', () => {
    const legacy = (id: string, atMin: number, green: number): DesiredRow => ({
      v: 1, id, type: 'desired', at: new Date(T0 + atMin * MS_PER_MINUTE).toISOString(), by: 'OP', why: 'legacy',
      phase: 'ACCEL', targets: { landsPerHour: 50, greensPerHour: green }, budgets: {},
      until: null, expiresAt: null, decision: 'approved',
    });
    appendRow(root, legacy('old', 0, 30));
    appendRow(root, legacy('newest', 10, 20));
    expect(liveDeciderTargets(root)).toEqual({ landsPerHour: 50, greensPerHour: 20 });
    expect(put('GUARDIAN', 20).targets).toEqual({ landsPerHour: 50, greensPerHour: 20 });
  });

  test('NEVER: automatic explicit numbers refused · SURGE own targets are no carry source · no decider row → null', () => {
    expect(liveDeciderTargets(root)).toBeNull();
    put('OP', 0, { land: 50, green: 30 });
    const policy = livePhasePolicy();
    const bad = decideSet({ phase: 'ACCEL', green: 5, budgets: {}, by: 'GUARDIAN', why: 'explicit' }, policy, standingTargets(), liveCaps(policy), new Date(T0 + MS_PER_MINUTE), liveDeciderTargets(root));
    expect(bad.ok).toBe(false);
    put('OP', 10, { phase: 'SURGE' });
    expect(liveDeciderTargets(root)).toEqual({ landsPerHour: 50, greensPerHour: 30 });
    expect(readRows(root).filter(r => r.type === 'desired').length).toBe(2);
  });
});
