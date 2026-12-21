// SPOT-JOIN-GRACE (12-21 05:18Z): aws6's replacement went ready 05:13 and the budget shrink retired it as «the newest worker without
// work» 5 min later — fleet placement was 0 for a readiness incident, not for the host. A fresh worker is not idle and not the pick.
import { describe, expect, test } from 'bun:test';
import { inJoinGrace, loadSpotPolicy } from './spot-workers.js';

const now = new Date('2026-12-21T05:18:47Z');
describe('join grace', () => {
  const pol = loadSpotPolicy();
  test('the shipped policy carries a positive join grace', () => {
    expect(pol.fleet.joinGraceMin).toBeGreaterThan(0);
  });
  test('ready 5 min ago is in grace · ready an hour ago or still onboarding is not', () => {
    expect(inJoinGrace({ state: 'ready', stateAt: '2026-12-21T05:13:40Z' }, pol, now)).toBe(true);
    expect(inJoinGrace({ state: 'ready', stateAt: '2026-12-21T04:10:00Z' }, pol, now)).toBe(false);
    expect(inJoinGrace({ state: 'onboarding', stateAt: '2026-12-21T05:13:40Z' }, pol, now)).toBe(false);
  });
  test('grace 0 (ledger) turns it off', () => {
    expect(inJoinGrace({ state: 'ready', stateAt: '2026-12-21T05:13:40Z' }, { fleet: { ...pol.fleet, joinGraceMin: 0 } }, now)).toBe(false);
  });
});
