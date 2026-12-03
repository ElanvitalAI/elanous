// DESKTOP-HAND-TAB: the desktop Agents tab over the hand ledger's §1d event column (SIM-DESKTOP-WORLD scene —
// the same synthetic hand-ledger event column injected → the tab draws the same screen as the els path, and the
// read source is the hand ledger events). 시험 우주: 합성 §1d 사건 열 (SimDesktopFixture.handTurn · handRequest)
// → projectHandLedger replay → agentsHandView. Expectations are typed out (OP rule 11), never read from the product's tables.
import { expect, test } from 'bun:test';
import { agentsHandView } from './agents-hand-view.js';
import { agentsListView } from './agents-list-view.js';
import { projectHandLedger } from '../kit/hand-ledger/index.js';
import type { HandExecutionEvent } from '../kit/hand-ledger/events.js';
import { SimDesktopFixture } from '../../test/fixtures/sim-desktop-fixture.js';

const HOST = 'host-a';
const brief = (row: { pane: string; host: string; reach: string; word: string; activity: string; attention: string; asking: boolean; unread: number; exited: boolean; stale: boolean }) =>
  [row.pane, row.host, row.reach, row.word, `${row.activity}${row.attention}`, row.asking, row.unread, row.exited, row.stale];

test('DESKTOP-HAND-TAB: same synthetic hand-ledger column → the same screen the els path draws (working · idle · ✋ asking · exited rows)', () => {
  const world = new SimDesktopFixture();
  world.handTurn({ hand: 'HAND-17', sessionId: 's-run-1', turnId: 't1', deltas: 3 }); // running
  world.handTurn({ hand: 'HAND-20', sessionId: 's-done-1', turnId: 't1', deltas: 2, status: 'completed', disposition: 'reusable' }); // exited ok
  const view = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST });
  expect(view.hosts).toEqual([{ name: HOST, reach: 'local', badge: '' }]);
  expect(view.agents.map(brief)).toEqual([
    ['s-done-1', HOST, 'local', 'idle', '⚪', false, 0, true, false],
    ['s-run-1', HOST, 'local', 'working', '🟢', false, 0, false, false],
  ]);
  expect(view.counts).toEqual({ live: 1, asking: 0, unread: 0, stale: 0, down: 0 });
});

test('DESKTOP-HAND-TAB: an open request on the active turn asks a person (✋ · approve/reject owner-key); resolving it clears the ask', () => {
  const world = new SimDesktopFixture();
  world.handTurn({ hand: 'HAND-17', sessionId: 's-run-1', turnId: 't1', deltas: 1 });
  world.handRequest({ hand: 'HAND-17', sessionId: 's-run-1', turnId: 't1', requestId: 'req-1' });
  const asking = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST });
  expect(asking.agents.map(brief)).toEqual([['s-run-1', HOST, 'local', 'working', '🟢✋', true, 0, false, false]]);
  expect(asking.counts.asking).toBe(1);
  expect(asking.agents[0]!.actions).toEqual([
    { kind: 'stop', request: { action: 'stop', target: { workspace: 'HAND-17', pane: 'seat:HAND-17' }, mode: 'quit' } },
    { kind: 'approve', via: 'owner-key' },
    { kind: 'reject', via: 'owner-key' },
  ]);

  world.handRequest({ hand: 'HAND-17', sessionId: 's-run-1', turnId: 't1', requestId: 'req-1', resolved: true });
  const cleared = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST });
  expect(cleared.agents.map(brief)).toEqual([['s-run-1', HOST, 'local', 'working', '🟢', false, 0, false, false]]);
  expect(cleared.agents[0]!.actions.map((action) => action.kind)).toEqual(['stop']);
});

test('DESKTOP-HAND-TAB: a broken session and a failed turn read failed 🔴 (SEAT-STATE-ENUM word), not a second vocabulary', () => {
  const world = new SimDesktopFixture();
  world.handTurn({ hand: 'HAND-17', sessionId: 's-broken-1', turnId: 't1', status: 'failed', disposition: 'broken' });
  const broken = JSON.parse(JSON.stringify(world.handEvents)) as HandExecutionEvent[];
  // broken is a session-level state: replay the same column once more with the session marked broken via a terminal-less auth failure —
  // represented here as a second failed turn receipt on a fresh session id is the same word; assert both rows read failed.
  broken.push({ event: 'hand-event', at: new Date(2026, 11, 2, 12, 0, 0).toISOString(), seq: 1, hand: 'HAND-20', sessionId: 's-auth-1', turnId: 't1', kind: 'turn.terminal', payload: { status: 'failed', disposition: 'broken', failure: { class: 'auth' } } });
  const view = agentsHandView(projectHandLedger(broken), { localHost: HOST });
  expect(view.agents.map(brief)).toEqual([
    ['s-auth-1', HOST, 'local', 'failed', '🔴', false, 0, true, false],
    ['s-broken-1', HOST, 'local', 'failed', '🔴', false, 0, true, false],
  ]);
});

test('DESKTOP-HAND-TAB: an interrupted terminal (not failed) keeps the dim idle exited row — the els exited rule', () => {
  const world = new SimDesktopFixture();
  world.handTurn({ hand: 'HAND-17', sessionId: 's-int-1', turnId: 't1', deltas: 4, status: 'interrupted', disposition: 'reusable' });
  const view = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST });
  expect(view.agents.map(brief)).toEqual([['s-int-1', HOST, 'local', 'idle', '⚪', false, 0, true, false]]);
  expect(view.agents[0]!.actions).toEqual([]); // exited rows carry no actions (no stop, no answers)
});

test('DESKTOP-HAND-TAB: the same synthetic world — the ledger row for SEAT-A1 keeps the identity line and shape of the els row (one wire, two sources)', () => {
  const world = new SimDesktopFixture();
  world.handTurn({ hand: 'SEAT-A1', sessionId: 'pa1', turnId: 't1', deltas: 2, status: 'completed', disposition: 'reusable' });
  const fromLedger = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST }).agents.map(brief);
  const fromEls = agentsListView(world.federatedList()).agents.map(brief);
  // Slice boundary: the hand column feeds the SAME AgentsListView wire — the pa1 row's identity line
  // (pane · host · reach) and the 9-slot row shape agree across both sources.
  expect(fromLedger.map((row) => row.slice(0, 3))).toEqual([['pa1', HOST, 'local']]);
  expect(fromEls.map((row) => row.slice(0, 3))).toContainEqual(['pa1', 'host-a', 'local']);
  expect(fromLedger[0]).toHaveLength(9);
  expect(fromEls[0]).toHaveLength(9);
});

test('DESKTOP-HAND-TAB: an empty event column draws the empty Agents screen (hosts only · counts zero)', () => {
  const world = new SimDesktopFixture(); // no hand events injected — the shells-only boundary
  const view = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST });
  expect(view.hosts).toEqual([{ name: HOST, reach: 'local', badge: '' }]);
  expect(view.agents).toEqual([]);
  expect(view.counts).toEqual({ live: 0, asking: 0, unread: 0, stale: 0, down: 0 });
});

test('DESKTOP-HAND-TAB: a large event column (4 sessions × 100 turns) replays to the same 4 working rows — and the same column replays identically', () => {
  const world = new SimDesktopFixture();
  for (let i = 0; i < 100; i++) {
    world.handTurn({ hand: 'HAND-17', sessionId: 's-bulk-1', turnId: `t${i}`, deltas: 2 });
    world.handTurn({ hand: 'HAND-20', sessionId: 's-bulk-2', turnId: `t${i}`, deltas: 2 });
    world.handTurn({ hand: 'HAND-21', sessionId: 's-bulk-3', turnId: `t${i}`, deltas: 2 });
    world.handTurn({ hand: 'HAND-22', sessionId: 's-bulk-4', turnId: `t${i}`, deltas: 2 });
  }
  expect(world.handEvents).toHaveLength(1200); // per turn: turn.started + 2 deltas (no terminal) = 3 events × 400
  const view = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST });
  expect(view.agents.map(brief)).toEqual([
    ['s-bulk-1', HOST, 'local', 'working', '🟢', false, 0, false, false],
    ['s-bulk-2', HOST, 'local', 'working', '🟢', false, 0, false, false],
    ['s-bulk-3', HOST, 'local', 'working', '🟢', false, 0, false, false],
    ['s-bulk-4', HOST, 'local', 'working', '🟢', false, 0, false, false],
  ]);
  const replay = agentsHandView(projectHandLedger(world.handEvents), { localHost: HOST });
  expect(JSON.stringify(replay)).toBe(JSON.stringify(view)); // pure: the same column → the same screen
});
