// DESKTOP-AGENTS-LIST (slice 1): the desktop Agents list over the synthetic desktop world (SIM-DESKTOP-WORLD) — host-a local ·
// host-b up · host-c down, SEAT-A1 asking while an approval is open. 시험 우주: 합성 연방 `els ls` 답 → 실제 els 파서·패널 행.
// Expectations are typed out (OP rule 11), never built from the product's tables — except the «no duplicate list» check, which
// must equal agentPanelRows' own answer by construction.
import { expect, test } from 'bun:test';
import { agentsListView, type AgentsListRow } from './agents-list-view.js';
import { parsePaneRows, parseRemoteRows } from './attach-view.js';
import { runTabMenuDoorAction, type DoorRequest } from './migrate-door.js';
import { agentPanelRows, withCommands } from './space-tabs-view.js';
import { TAB_MENU_ACTIONS } from './tab-badge.js';
import { SimDesktopFixture } from '../../test/fixtures/sim-desktop-fixture.js';

const STOP_A1 = { kind: 'stop', request: { action: 'stop', target: { workspace: 'SEAT-A1', pane: 'seat:SEAT-A1' }, mode: 'quit' } };
const STOP_A2 = { kind: 'stop', request: { action: 'stop', target: { workspace: 'SEAT-A2', pane: 'seat:SEAT-A2' }, mode: 'quit' } };
const STOP_B1 = { kind: 'stop', request: { action: 'stop', target: { workspace: 'SEAT-B1', pane: 'seat:SEAT-B1' }, mode: 'quit' } };
const ANSWER = [{ kind: 'approve', via: 'owner-key' }, { kind: 'reject', via: 'owner-key' }];
const brief = (row: AgentsListRow) => [row.pane, row.host, row.reach, row.word, `${row.activity}${row.attention}`, row.asking, row.unread, row.exited, row.stale];

test('local · up · down hosts: badges and rows match the world; ✋ only on the asking pane, ✉2 on the unread one', () => {
  const world = new SimDesktopFixture();
  world.approval('approval-1', 'echo safe');
  const view = agentsListView(world.federatedList());
  expect(view.hosts).toEqual([
    { name: 'host-a', reach: 'local', badge: '' },
    { name: 'host-b', reach: 'up', badge: '' },
    { name: 'host-c', reach: 'down', badge: '✕' },
  ]);
  expect(view.agents.map(brief)).toEqual([
    ['pa1', 'host-a', 'local', 'idle', '⚪✋', true, 0, false, false],
    ['pa2', 'host-a', 'local', 'working', '🟢✉2', false, 2, false, false],
    ['host-b:wb/tb1/pb1', 'host-b', 'up', 'working', '🟢', false, 0, false, false],
  ]);
  expect(view.agents.map((row) => row.title)).toEqual(['ask [build unknown]', 'build [build unknown]', 'review [build unknown]']);
  expect(view.agents.some((row) => row.host === 'host-c')).toBe(false);
  expect(view.counts).toEqual({ live: 3, asking: 1, unread: 2, stale: 0, down: 1 });
});

test('stop carries mode «quit» on every live row; approve/reject only on the asking row, via the owner key (no door here)', () => {
  const world = new SimDesktopFixture();
  world.approval('approval-1', 'echo safe');
  const view = agentsListView(world.federatedList());
  expect(view.agents.map((row) => row.actions) as unknown).toEqual([[STOP_A1, ...ANSWER], [STOP_A2], [STOP_B1]]);
});

test('the ledger moves the list: approve clears ✋, reject clears ✋, stop through the door leaves one «exited» row', async () => {
  const approved = new SimDesktopFixture();
  approved.approval('approval-1', 'echo safe'); approved.approve('approval-1');
  expect(agentsListView(approved.federatedList()).agents.map(brief)[0]).toEqual(['pa1', 'host-a', 'local', 'idle', '⚪', false, 0, false, false]);

  const rejected = new SimDesktopFixture();
  rejected.approval('approval-2', 'echo refused'); rejected.reject('approval-2');
  expect(() => rejected.approve('approval-2')).toThrow('invalid approval');
  expect(rejected.readEvents()).toEqual([
    { type: 'approval.requested', id: 'approval-2', command: 'echo refused' },
    { type: 'approval.rejected', id: 'approval-2' },
  ]);
  const afterReject = agentsListView(rejected.federatedList());
  expect(afterReject.agents[0]!.asking).toBe(false);
  expect(afterReject.agents[0]!.actions as unknown).toEqual([STOP_A1]);

  // The stop goes through the existing door action only; the world records exactly the request it carried.
  const world = new SimDesktopFixture();
  const stop = agentsListView(world.federatedList()).agents[0]!.actions.find((action) => action.kind === 'stop')!;
  const sent: DoorRequest[] = [];
  await runTabMenuDoorAction(TAB_MENU_ACTIONS.find((spec) => spec.action === 'stop')!, 'SEAT-A1', { send: async (request) => { sent.push(request); return 'ok'; } });
  expect(sent).toEqual([(stop as { request: DoorRequest }).request]);
  world.stop('pa1', sent[0]!.mode as 'quit');
  expect(world.readEvents()).toEqual([{ type: 'pane.stopped', id: 'pa1', mode: 'quit' }]);
  const after = agentsListView(world.federatedList());
  expect(after.agents.map(brief)).toEqual([
    ['pa1', 'host-a', 'local', 'done', '✅', false, 0, true, false],
    ['pa2', 'host-a', 'local', 'working', '🟢✉2', false, 2, false, false],
    ['host-b:wb/tb1/pb1', 'host-b', 'up', 'working', '🟢', false, 0, false, false],
  ]);
  expect(after.agents[0]!.actions).toEqual([]);
  expect(after.counts).toEqual({ live: 2, asking: 0, unread: 2, stale: 0, down: 1 });
});

test('a down host\'s last known row stays only as stale «✕» history: never live, never asking, no actions', () => {
  const world = new SimDesktopFixture();
  const last: AgentsListRow = { pane: 'host-c:wc/tc1/pc1', host: 'host-c', reach: 'up', seat: 'SEAT-C1', title: 'old [build unknown]', word: 'working',
    activity: '🟢', attention: '✋', asking: true, unread: 0, exited: false, stale: false, actions: [STOP_B1 as never] };
  const view = agentsListView(world.federatedList(), { lastKnown: [last] });
  expect(view.agents.map(brief).at(-1)).toEqual(['host-c:wc/tc1/pc1', 'host-c', 'down', 'working', '🟢', false, 0, false, true]);
  expect(view.agents.at(-1)!.actions).toEqual([]);
  expect(view.counts).toEqual({ live: 3, asking: 0, unread: 2, stale: 1, down: 1 });
  // A host that is up again drops its stale rows: only the down host's last rows are kept.
  expect(agentsListView(world.federatedList(), { lastKnown: [{ ...last, host: 'host-b' }] }).counts.stale).toBe(0);
});

test('no duplicate list: the rows are agentPanelRows\' rows for the same answer — same panes, same order', () => {
  const world = new SimDesktopFixture();
  world.approval('approval-1', 'echo safe');
  world.stop('pa2', 'quit');
  const fed = world.federatedList();
  const parsed = JSON.parse(fed) as { panes: { reach: string }[] };
  const local = JSON.stringify({ ...parsed, panes: parsed.panes.filter((row) => row.reach === 'local') });
  const shown = withCommands([...parsePaneRows(local), ...parseRemoteRows(fed)], local);
  const panel = agentPanelRows(shown.map((row) => ({ row })), shown).map(({ entry, exited }) => [entry.row.pane, exited]);
  expect(agentsListView(fed).agents.map((row) => [row.pane, row.exited])).toEqual(panel);
  expect(panel).toEqual([['pa1', false], ['pa2', true], ['host-b:wb/tb1/pb1', false]]);
});

test('malformed answers give an empty list, never a throw', () => {
  expect(agentsListView('not json')).toEqual({ hosts: [], agents: [], counts: { live: 0, asking: 0, unread: 0, stale: 0, down: 0 } });
});
