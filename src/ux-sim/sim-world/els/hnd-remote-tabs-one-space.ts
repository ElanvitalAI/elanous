// ELS-HND-REMOTE-TABS-ONE-SPACE-1 — Local and remote hands share one HND space.
// The existing HND contract (side list · tab row · status board · fed snapshot · desktop agents list) holds when the
// remote hands are the named hosts mbp and minih, merged with the local hand. The host is a badge; the pane address
// and the seat id stay as listed. Expectations are literals. LLM 0 · no network · no files written.
import { agentsListView } from '../../../els/agents-list-view.js';
import type { PaneRow } from '../../../els/attach-view.js';
import { buildFedSnapshot, formatSnapshot } from '../../../fed-observe/snapshot.js';
import { boardSpaceOf, filterPanesBySeatState, statusBoardLines } from '../../../els/seat-status.js';
import { buildTabRow, layoutSpaceList, logicalSpaceRows } from '../../../els/space-tabs-view.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const strip = (line: string): string => line.replace(/\u001b\[[0-9;]*m/gu, '').trimEnd();
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

const OP: PaneRow & { agent: string } = { pane: 'p-op', wsId: 'w-op', workspace: 'OP', title: 'OP', state: 'idle', seat: 'OP', agent: 'eln' };
const LOCAL: PaneRow & { agent: string } = { pane: 'p-h01', wsId: 'w-hnd', workspace: 'HND', title: 'HAND-01', state: 'idle', seat: 'HAND-01', agent: 'eln' };
const remote = (host: string, seat: string): PaneRow & { agent: string } => ({
  pane: `${host}:w${host}/t1/p-${seat}`, wsId: `${host}:w${host}`, workspace: `⇄${host} HND`, title: seat,
  state: 'idle', seat, remote: host, remoteSpace: 'HND', agent: 'eln',
});

async function runHndRemoteTabsOneSpace(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const mbp = remote('mbp', 'HAND-41');
  const minih = remote('minih', 'HAND-42');
  const rows = [OP, LOCAL, mbp, minih];
  const lines = layoutSpaceList(rows, 'p-op', 60, 60).lines.map(strip);
  const rule = lines.findIndex((line) => /^─+$/u.test(line));
  const spaces = lines.slice(0, rule < 0 ? lines.length : rule);
  if (spaces.filter((line) => /^ +HND\b/u.test(line)).length !== 1) return fail('P1-one-space', spaces);
  if (spaces.some((line) => line.includes('⇄') || /\bMBP\b|\bMINIH\b/u.test(line))) return fail('P1-host-is-not-a-space', spaces);
  const band = lines.findIndex((line) => /^ ⌄ HND +3$/u.test(line));
  const under = band < 0 ? '' : lines.slice(band + 1, band + 10).join('\n');
  if (band < 0 || !under.includes('HAND-41@mbp') || !under.includes('HAND-42@minih')) return fail('P2-band', { band, under });
  const focused = layoutSpaceList(rows, mbp.pane, 60, 40).lines.map(strip);
  const focusedRule = focused.findIndex((line) => /^─+$/u.test(line));
  const subtitle = focused.slice(0, focusedRule < 0 ? focused.length : focusedRule).some((line) => line.trim() === '3 agents · 3 hosts');
  const tabs = buildTabRow(rows, mbp.pane, 200).tabs.map((tab) => tab.pane);
  const wantTabs = ['p-h01', 'mbp:wmbp/t1/p-HAND-41', 'minih:wminih/t1/p-HAND-42'];
  if (!subtitle || tabs.join(',') !== wantTabs.join(',')) return fail('P3-tabs', { subtitle, tabs, wantTabs });
  const identity = logicalSpaceRows(rows).map((row) => [row.pane, row.remote ?? 'local', row.seat, row.wsId]);
  const wantIdentity = [
    ['p-op', 'local', 'OP', 'w-op'], ['p-h01', 'local', 'HAND-01', 'w-hnd'],
    ['mbp:wmbp/t1/p-HAND-41', 'mbp', 'HAND-41', 'w-hnd'], ['minih:wminih/t1/p-HAND-42', 'minih', 'HAND-42', 'w-hnd'],
  ];
  if (JSON.stringify(identity) !== JSON.stringify(wantIdentity)) return fail('P4-identity', { identity, wantIdentity });

  const hands = { isHand: (seat: string) => /^HAND-/u.test(seat), home: 'HND' };
  const status = (state: string) => ({ state, since: 1_000 });
  const panes = [
    { seat: 'HAND-01', workspace: 'HND', host: 'hq', address: 'hq:whnd/t1/p1', status: status('IDLE') },
    { seat: 'HAND-41', workspace: 'wmbp', host: 'mbp', address: 'mbp:wmbp/t1/p2', status: status('WORKING') },
    { seat: 'HAND-42', host: 'minih', address: 'minih:wminih/t1/p3', status: status('IDLE') },
  ];
  const board = statusBoardLines(panes, 61_000, { hands });
  const wantBoard = [
    'SPACE  SEAT     HOST   STATE    REASON  SINCE  MODEL  ADDRESS',
    'HND    HAND-01  hq     IDLE     -       1m     -      hq:whnd/t1/p1',
    'HND    HAND-41  mbp    WORKING  -       1m     -      mbp:wmbp/t1/p2',
    'HND    HAND-42  minih  IDLE     -       1m     -      minih:wminih/t1/p3',
  ];
  if (board.join('\n') !== wantBoard.join('\n')) return fail('P5-board', { board, wantBoard });
  const filtered = filterPanesBySeatState(panes, { ws: 'HND', hands, host: 'minih' }).map((pane) => pane.seat);
  if (filtered.join(',') !== 'HAND-42' || boardSpaceOf(panes[1]!, hands) !== 'HND') return fail('P5-filter', { filtered });

  const snapshot = buildFedSnapshot({
    now: new Date('2026-12-08T07:00:00Z'), installedSha: null, handsHome: 'HND', turns: null, errors: null, queues: null, mail: null, hands: null, blocks: null, unmeasured: [],
    panes: [
      { seat: 'HAND-01', workspace: 'HND', host: 'hq', status: { state: 'IDLE' } },
      { seat: 'HAND-41', workspace: 'wmbp', host: 'mbp', status: { state: 'WORKING' } },
      { seat: 'HAND-42', host: 'minih', status: { state: 'IDLE' } },
    ],
    pool: [
      { seat: 'HAND-01', home: 'OP', state: 'idle' }, { seat: 'HAND-41', home: 'OP', state: 'working' }, { seat: 'HAND-42', home: 'OP', state: 'idle' },
    ],
  } as unknown as Parameters<typeof buildFedSnapshot>[0]);
  const bySeat = new Map(snapshot.seats.map((row) => [row.seat, row]));
  const spacesByHost = ['HAND-01', 'HAND-41', 'HAND-42'].map((seat) => [bySeat.get(seat)?.workspace, bySeat.get(seat)?.host]);
  if (JSON.stringify(spacesByHost) !== JSON.stringify([['HND', 'hq'], ['HND', 'mbp'], ['HND', 'minih']])) return fail('P6-snapshot', spacesByHost);
  const text = formatSnapshot(snapshot);
  // PANE column carries the seat state when the pane has no address (snapshot.ts pad).
  if (!text.includes('HAND-41        hand   HND    mbp      WORKING') || !text.includes('HAND-42        hand   HND    minih    IDLE')) return fail('P6-text', text.split('\n').filter((line) => line.startsWith('HAND-')));

  const listing = JSON.stringify({
    hosts: [{ name: 'hq', reach: 'local' }, { name: 'mbp', reach: 'up' }, { name: 'minih', reach: 'up' }],
    workspaces: [{ id: 'w-hnd', name: 'HND' }], remoteWorkspaces: [], tabs: [],
    panes: [
      { reach: 'local', host: 'hq', pane: 'p-h01', tab: 't', address: 'w-hnd/t/p-h01', workspace: 'HND', title: 'HAND-01', seat: 'HAND-01', kind: 'eln', state: 'idle' },
      { reach: 'up', host: 'mbp', ws: 'wmbp', tab: 't1', pane: 'p1', address: 'mbp:wmbp/t1/p1', workspace: 'HND', title: 'HAND-41', seat: 'HAND-41', kind: 'eln', state: 'idle' },
      { reach: 'up', host: 'minih', ws: 'wminih', tab: 't1', pane: 'p1', address: 'minih:wminih/t1/p1', workspace: 'HND', title: 'HAND-42', seat: 'HAND-42', kind: 'eln', state: 'idle' },
    ],
  });
  const agents = agentsListView(listing).agents.map((row) => [row.seat, row.space, row.host]);
  const wantAgents = [['HAND-01', 'HND', 'hq'], ['HAND-41', 'HND', 'mbp'], ['HAND-42', 'HND', 'minih']];
  if (JSON.stringify(agents) !== JSON.stringify(wantAgents)) return fail('P7-agents', { agents, wantAgents });
  ctx.recorder.event('els:hnd-remote-tabs-one-space', { hosts: ['local', 'mbp', 'minih'], space: 'HND', seed: ctx.seed });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HND-REMOTE-TABS-ONE-SPACE',
    title: 'Local and remote hands share one HND space',
    run: runHndRemoteTabsOneSpace,
  },
];
