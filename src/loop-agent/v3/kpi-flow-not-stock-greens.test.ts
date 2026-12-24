// KPI-FLOW-NOT-STOCK-GREENS — the butler surface must read the SAME definition the throughput
// controller reads: yellow→green transitions in the release-checklist history within the last hour
// (one number on every surface). NOT the stock of distinct still-green signed cells. Negative
// controls: a board that cannot be read is an honest 0 (function contract) · a re-signed
// already-green cell (no transition) counts 0 · version null counts 0 · future events never count.
import { describe, expect, test } from 'bun:test';
import { butlerGreensLastHour } from './kind-runners.js';
import { countGreenTransitions } from '../../loops/greens-flow.js';
import type { ChecklistHistory } from '../../release-loop/checklist.js';

const T0 = Date.parse('2026-12-24T00:00:00Z');
const now = T0 + 60 * 60_000; // one hour after T0: rows at +10m…+50m sit inside the window, +70m is the future
const h = (min: number, from: string, to: string, id = 'X'): ChecklistHistory =>
  ({ id, field: 'status', from, to, at: new Date(T0 + min * 60_000).toISOString(), by: 'JUD', released: '0.4.25', dev: '0.4.25' });

describe('butlerGreensLastHour — flow (yellow→green transitions), not stock', () => {
  test('reads the same transition count as countGreenTransitions (the controller surface)', () => {
    const history = [h(30, 'yellow', 'green'), h(10, 'green', 'green'), h(20, 'yellow', 'yellow'), h(50, 'yellow', 'green')];
    const flow = countGreenTransitions(history, now);
    expect(flow).toBe(2);
    expect(butlerGreensLastHour('0.4.25', now, () => history)).toBe(flow);
  });

  test('a re-signed already-green cell (stock, no transition) counts 0 — the old divergence, fixed', () => {
    // A signed twice · B signed · C reversed · D outside the window — the v3-listed fixture: stock was 2.
    // Under the flow definition the SAME events carry 0 transitions (no yellow→green row at all): greens/h = 0.
    const history = [h(30, 'green', 'green', 'A'), h(30, 'green', 'green', 'B')];
    expect(butlerGreensLastHour('0.4.25', now, () => history)).toBe(0);
  });

  test('stock 16 · 1 transition in the hour → exactly 1 (the cell\'s done-when board)', () => {
    const history = [
      ...Array.from({ length: 16 }, (_, i): ChecklistHistory => h(45, 'green', 'green', `stock-${i}`)),
      h(30, 'yellow', 'green', 'the-one'),
    ];
    expect(butlerGreensLastHour('0.4.25', now, () => history)).toBe(1);
  });

  test('version null → 0 (a board that is not there is not a false flow)', () => {
    expect(butlerGreensLastHour(null, now)).toBe(0);
  });

  test('a throw from the read door degrades to an honest empty board (never a crash)', () => {
    expect(butlerGreensLastHour('0.4.25', now, () => { throw new Error('boom'); })).toBe(0);
  });

  test('future-dated transitions are not observations yet', () => {
    const future = [h(70, 'yellow', 'green')]; // at = T0+70m > now = T0+1m
    expect(butlerGreensLastHour('0.4.25', now, () => future)).toBe(0);
  });
});
