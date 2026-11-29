// HAND-NAME-GENERAL ② sim scene — a burst of 3 hands goes through the seat door: only general names (free HAND-<nn> first,
// then the next free HAND-<nn>), the space = the pool's own space HND (seat-roles.yaml hands.home_workspace · never OP or TC), and the
// first-turn readback closes the hand that never pulled. The 11-29 03:2x shape (legacy-named seats with no pane, launched
// into OP as `codex -p seat`) is not picked at all. Expected values are literals.
import { expect, test } from 'bun:test';
import { pickBurstHands } from '../kit/seat-area/contract.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { DEFAULT_BURST_CONFIG, startBurst, type BurstState } from '../loops/op-pulse-burst.js';
import { actuateBurst, burstActuatorPolicyPath, parseBurstActuatorPolicy } from '../loops/op-pulse-burst-actuate.js';
import { firstTurnIn } from '../loops/op-pulse-live.js';
import { readFileSync } from 'node:fs';

const policy = loadSeatRoles();
const b = (address: string) => ({ address, host: 'local', wake: 'none' });
const bindings = [b('HAND-01'), b('HAND-02'), b('HAND-05'), b('HAND-ZZ-ELN-1'), b('TC-H-07')];
const live = [{ seat: 'HAND-02', address: 'w1/t1/p2', kind: 'eln' }];
const taken = new Set(['HAND-01', 'HAND-02', 'HAND-05', 'HAND-ZZ-ELN-1', 'TC-H-07']);

test('burst picks: free HAND-<nn>, then the next free HAND-<nn> — all into the pool space HND, never OP or TC', () => {
  const spaces = [{ name: 'OP', id: 'w-op' }, { name: 'TC', id: 'w-tc', coordinatorSeat: 'TC' }, { name: 'HND', id: 'w-hnd' }];
  const r = pickBurstHands({ bindings, policy, live, taken, workspaces: spaces, count: 3 });
  expect(r).toEqual({ picks: [{ seat: 'HAND-01', ws: 'w-hnd', mint: false }, { seat: 'HAND-05', ws: 'w-hnd', mint: false }, { seat: 'HAND-03', ws: 'w-hnd', mint: true }], skipped: [] });
  // no HND space yet: the picks name it and els creates it on the first open
  const fresh = pickBurstHands({ bindings, policy, live, taken, workspaces: spaces.slice(0, 2), count: 1 });
  expect(fresh).toEqual({ picks: [{ seat: 'HAND-01', ws: 'HND', mint: false }], skipped: [], homeCreated: true });
});

test('first-turn readback: the hand with a work-next row stays, the silent one is closed after readback_min', async () => {
  const burstPolicy = parseBurstActuatorPolicy(readFileSync(burstActuatorPolicyPath(), 'utf8'));
  const T0 = new Date('2026-11-29T03:20:00.000Z');
  const later = new Date(T0.getTime() + (burstPolicy.lanes.hands.readbackMin! + 5) * 60_000);
  const ledger = [
    JSON.stringify({ at: '2026-11-29T03:22:00.000Z', seat: 'HAND-01', outcome: 'claimed', cell: 'X' }),
    JSON.stringify({ at: '2026-11-29T03:10:00.000Z', seat: 'HAND-05', outcome: 'empty' }), // before its launch — not a first turn
  ].join('\n');
  const preset = DEFAULT_BURST_CONFIG.presets.find((p) => p.name === '4h')!;
  const until = new Date(T0.getTime() + preset.hours * 3_600_000).toISOString();
  const state: BurstState = { ...startBurst({ goal: 'land', until, scope: ['ALL'], by: 'OP', now: T0, preset }, null),
    launches: [{ lane: 'hands', id: 'p-a', host: 'HAND-01', at: T0.toISOString() }, { lane: 'hands', id: 'p-b', host: 'HAND-05', at: T0.toISOString() }] };
  const closed: string[] = [];
  const r = await actuateBurst({ state, plan: [], policy: burstPolicy, lanes: DEFAULT_BURST_CONFIG.lanes, now: later, stage: 'live',
    actuators: { up: {}, close: async (l) => { closed.push(l.id); }, firstTurn: (l) => firstTurnIn(ledger, l) } });
  expect(closed).toEqual(['p-b']);
  expect(r.rows.map((x) => `${x.status} ${x.executed} ${x.ids.join(',')} ${x.note}`)).toEqual([`did -1 p-b HAND-05: no first turn (work next) in ${burstPolicy.lanes.hands.readbackMin} min — closed`]);
  expect(r.state.launches.map((l) => `${l.id} ${l.closedAt ? 'closed' : 'open'}`)).toEqual(['p-a open', 'p-b closed']);
  // inside the window nothing is judged yet
  const early = await actuateBurst({ state, plan: [], policy: burstPolicy, lanes: DEFAULT_BURST_CONFIG.lanes, now: new Date(T0.getTime() + 60_000), stage: 'live',
    actuators: { up: {}, close: async () => { throw new Error('must not close'); }, firstTurn: () => false } });
  expect(early.rows).toEqual([]);
});
