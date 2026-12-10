// kit/stall-elan — pure functions. Expected values are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { accountKpis, accountLine } from './contract.js';
import { elanHandRows, handChoices, stallElanFacet, stallKpis, trackResolve, EMPTY_RESOLVE, type HandInput } from './index.js';

const P = { demandMin: 10, releaseAfterMin: 30, providerRepeat: 2, choiceHandsMax: 6 };
const hand = (x: Partial<HandInput> & { seat: string; kind: string; minutes: number }): HandInput => ({ address: `h:${x.seat}`, host: 'h', sinceMs: 0, ...x });

describe('elan rows · fences', () => {
  test('kinds: host down first · a prompt outranks the screen · working with no fact = no row · idle without work = no row', () => {
    const rows = elanHandRows([
      hand({ seat: 'A', kind: 'working', minutes: 3, screenClass: 'stale-build' }),
      hand({ seat: 'B', kind: 'approval', minutes: 8, screenClass: 'llm-error-stopped', approvalSafe: false }),
      hand({ seat: 'C', kind: 'dependency', minutes: 50, hostDown: true }),
      hand({ seat: 'D', kind: 'working', minutes: 9 }),
      hand({ seat: 'E', kind: 'idle', minutes: 20, hasWork: false }),
      hand({ seat: 'F', kind: 'idle', minutes: 12, hasWork: true }),
    ]);
    expect(rows.map(r => [r.seat, r.elanKind])).toEqual([['C', 'host-down'], ['F', 'idle'], ['B', 'approval'], ['A', 'stale-build']]);
  });
  test('approval: safe-approve only past the classifier · never a retarget into the prompt', () => {
    const [unsafe] = elanHandRows([hand({ seat: 'B', kind: 'approval', minutes: 8, approvalSafe: false })]);
    expect(handChoices(unsafe!, P).map(c => c.action)).toEqual(['deadline-card']);
    const [safe] = elanHandRows([hand({ seat: 'S', kind: 'approval', minutes: 2, approvalSafe: true })]);
    expect(handChoices(safe!, P).map(c => c.action)).toEqual(['safe-approve', 'deadline-card']);
  });
  test('release only from an errored / unreachable hand holding WIP past releaseAfterMin · escalate only after the card', () => {
    const rows = elanHandRows([
      hand({ seat: 'C', kind: 'dependency', minutes: 31, hostDown: true, heldCells: ['WIP-1'], carded: true }),
      hand({ seat: 'J', kind: 'judge', minutes: 45, heldCells: ['WIP-2'] }),
    ]);
    // oldest first: J (45 min · not errored → no release) then C (31 min · host down · WIP · carded)
    expect(rows.map(r => handChoices(r, P).map(c => c.action))).toEqual([['retarget-hand', 'deadline-card'], ['release-lease', 'escalate-stall']]);
  });
  test('zombie-working exposes probe-zombie in the choice table during ordered ladder and after rules spend', () => {
    const [probing] = elanHandRows([hand({ seat: 'Z', kind: 'zombie-working', minutes: 8, ruleStep: 'probe-zombie' })]);
    expect(handChoices(probing!, P).map(c => c.action)).toEqual(['probe-zombie']);
    const [spent] = elanHandRows([hand({ seat: 'Z', kind: 'zombie-working', minutes: 35, ruleStep: null, heldCells: ['W-1'] })]);
    expect(handChoices(spent!, P).map(c => c.action)).toEqual(['probe-zombie', 'release-lease', 'quarantine-zombie']);
  });
});

describe('facet · KPIs · resolve', () => {
  test('demand = past demandMin · KPI = those the rules still have a rung for', () => {
    const rows = elanHandRows([
      hand({ seat: 'A', kind: 'decision', minutes: 25, ruleStep: null }),
      hand({ seat: 'B', kind: 'judge', minutes: 12, ruleStep: 'retarget-hand' }),
      hand({ seat: 'C', kind: 'pregate', minutes: 4, ruleStep: 'retarget-hand' }),
    ]);
    const f = stallElanFacet(rows, P, { name: 'stalled_hands_over_10m', target: 0, dir: 'at_most' });
    expect([f.demand, f.kpi?.value, f.demandLine]).toEqual([2, 1, '10분 넘게 멈춘 손 2 (judge 1 · decision 1) · 규칙 단계 남음 1']);
    expect(stallKpis(rows, 7)).toEqual({ handsStalledMin: 25, stallToResolveP50: 7, handsIdleWithWork: 0 });
  });
  test('resolve: gone = resolved with its minutes · none resolved = oldest open · nothing = 0', () => {
    const t = Date.parse('2026-12-03T07:00:00Z');
    const a = trackResolve(EMPTY_RESOLVE, [{ key: 'A:x:1', sinceMs: t - 20 * 60_000 }], t, 24);
    expect(a.p50).toBe(20);
    const b = trackResolve(a.next, [], t + 5 * 60_000, 24);
    expect([b.p50, b.resolvedNow]).toEqual([25, 1]);
    expect(trackResolve(EMPTY_RESOLVE, [], t, 24).p50).toBe(0);
  });
});

describe('contract (a)(c)', () => {
  test('breach → action or missing organ · unknown source → its own row · met → nothing', () => {
    const rows = accountKpis([
      { name: 'k1', value: 2, ok: false, source: 's' },
      { name: 'k2', value: 3, ok: false, source: 's' },
      { name: 'k3', value: null, ok: null, source: 'els rows' },
      { name: 'k4', value: 0, ok: true, source: 's' },
    ], ['fix:T'], { fix: ['k1'] }, { k2: 'host down' });
    expect(rows).toEqual([
      { kpi: 'k1', verdict: 'action', refs: ['fix:T'], why: '1 actions executed' },
      { kpi: 'k2', verdict: 'missing-organ', refs: [], why: 'host down' },
      { kpi: 'k3', verdict: 'unknown-source', refs: [], why: 'source unreadable: els rows' },
    ]);
    expect(accountLine([])).toBe('엘란 계약 — KPI 위반 0');
  });
});
