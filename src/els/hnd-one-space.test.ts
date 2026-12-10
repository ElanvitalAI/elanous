// HND-ONE-SPACE (대표 12-02 12:5x «HND 스페이스 안에 원격손 · 서버별로 스페이스가 나뉘어야 할 이유?») — hands spread over three hosts
// read as ONE space «HND» on every operator surface (els side list · tab row · status-board · fed snapshot · desktop agents list);
// the host is a badge / column. The pane address (where the PTY lives) and the seat id (mail · cells) are unchanged.
// Expectations are literals, independent of the product's own constants.
import { describe, expect, test } from 'bun:test';
import { buildTabRow, layoutSpaceList, logicalSpaceRows } from './space-tabs-view.js';
import type { PaneRow } from './attach-view.js';
import { boardSpaceOf, filterPanesBySeatState, statusBoardLines } from './seat-status.js';
import { agentsListView } from './agents-list-view.js';
import { isPoolHand } from '../kit/seat-area/display.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { buildFedSnapshot, formatSnapshot } from '../fed-observe/snapshot.js';

const strip = (l: string): string => l.replace(/\u001b\[[0-9;]*m/gu, '').trimEnd();

// One local OP seat, one local hand in HQ's HND, and hands on three other hosts whose own space is also named HND.
const OP: PaneRow & { agent: string } = { pane: 'p-op', wsId: 'w-op', workspace: 'OP', title: 'OP', state: 'idle', seat: 'OP', agent: 'eln' };
const LOCAL_HAND: PaneRow & { agent: string } = { pane: 'p-h01', wsId: 'w-hnd', workspace: 'HND', title: 'HAND-01', state: 'idle', seat: 'HAND-01', agent: 'eln' };
const remote = (host: string, ws: string, seat: string): PaneRow & { agent: string } => ({ pane: `${host}:${ws}/t1/p-${seat}`, wsId: `${host}:${ws}`, workspace: `⇄${host} HND`, title: seat,
  state: 'idle', seat, remote: host, remoteSpace: 'HND', agent: 'eln' });
const A = remote('hosta', 'w111', 'HAND-21');
const B = remote('hostb', 'w222', 'HAND-CC-1');
const C = remote('hostc', 'w333', 'HAND-AGY-4');
// ELS-HND-REMOTE-TABS-ONE-SPACE-1: the named hosts the done-when asks for, merged into the same one space.
const MBP = remote('mbp', 'wmbp', 'HAND-41');
const MINIH = remote('minih', 'wminih', 'HAND-42');

const spacesRegion = (lines: readonly string[]): string[] => { const rule = lines.findIndex((l) => /^─+$/u.test(l)); return lines.slice(0, rule < 0 ? lines.length : rule); };

describe('els side list: hands of three hosts are one HND space', () => {
  test('with a local HND: one «HND» space line, no per-host space line', () => {
    const lines = layoutSpaceList([OP, LOCAL_HAND, A, B, C], 'p-op', 60, 40).lines.map(strip);
    const spaces = spacesRegion(lines);
    expect(spaces.filter((l) => /^ +HND\b/u.test(l)).length).toBe(1);
    expect(spaces.some((l) => l.includes('⇄') || /HOST[ABC]/u.test(l))).toBe(false);
    expect(spaces.some((l) => /^ +OP\b/u.test(l))).toBe(true);
  });
  test('with no local HND: the remote hands still share one «HND» space line', () => {
    const lines = layoutSpaceList([OP, A, B, C], 'p-op', 60, 40).lines.map(strip);
    const spaces = spacesRegion(lines);
    expect(spaces.filter((l) => /^ +HND\b/u.test(l)).length).toBe(1);
    expect(spaces.some((l) => l.includes('⇄'))).toBe(false);
  });
  test('the agents band «HND 4» holds every host\'s hand, each with its host as a badge', () => {
    const lines = layoutSpaceList([OP, LOCAL_HAND, A, B, C], 'p-op', 60, 60).lines.map(strip);
    const band = lines.findIndex((l) => /^ ⌄ HND +4$/u.test(l));
    expect(band).toBeGreaterThan(0);
    const under = lines.slice(band + 1, band + 12).join('\n');
    expect(under).toContain('HAND-21@hosta');
    expect(under).toContain('HAND-CC-1@hostb');
    expect(under).toContain('HAND-AGY-4@hostc');
  });
  test('selecting hostb\'s hand: the focused space subtitle counts hosts, the tab row walks all HND tabs', () => {
    const lines = layoutSpaceList([OP, LOCAL_HAND, A, B, C], B.pane, 60, 40).lines.map(strip);
    expect(spacesRegion(lines).some((l) => l.trim() === '4 agents · 4 hosts')).toBe(true);
    const row = buildTabRow([OP, LOCAL_HAND, A, B, C], B.pane, 200);
    expect(row.tabs.map((t) => t.pane)).toEqual(['p-h01', 'hosta:w111/t1/p-HAND-21', 'hostb:w222/t1/p-HAND-CC-1', 'hostc:w333/t1/p-HAND-AGY-4']);
  });
  test('mbp and minih hands merge into the same one HND space as the local hand', () => {
    const rows = [OP, LOCAL_HAND, MBP, MINIH];
    const lines = layoutSpaceList(rows, 'p-op', 60, 60).lines.map(strip);
    const spaces = spacesRegion(lines);
    expect(spaces.filter((l) => /^ +HND\b/u.test(l)).length).toBe(1);
    expect(spaces.some((l) => l.includes('⇄') || /\bMBP\b|\bMINIH\b/u.test(l))).toBe(false);
    const band = lines.findIndex((l) => /^ ⌄ HND +3$/u.test(l));
    expect(band).toBeGreaterThan(0);
    const under = lines.slice(band + 1, band + 10).join('\n');
    expect(under).toContain('HAND-41@mbp');
    expect(under).toContain('HAND-42@minih');
    const focused = layoutSpaceList(rows, MBP.pane, 60, 40).lines.map(strip);
    expect(spacesRegion(focused).some((l) => l.trim() === '3 agents · 3 hosts')).toBe(true);
    const row = buildTabRow(rows, MBP.pane, 200);
    expect(row.tabs.map((t) => t.pane)).toEqual(['p-h01', 'mbp:wmbp/t1/p-HAND-41', 'minih:wminih/t1/p-HAND-42']);
    const out = logicalSpaceRows(rows);
    expect(out.map((r) => [r.pane, r.remote ?? 'local', r.seat, r.wsId])).toEqual([
      ['p-op', 'local', 'OP', 'w-op'], ['p-h01', 'local', 'HAND-01', 'w-hnd'],
      ['mbp:wmbp/t1/p-HAND-41', 'mbp', 'HAND-41', 'w-hnd'], ['minih:wminih/t1/p-HAND-42', 'minih', 'HAND-42', 'w-hnd'],
    ]);
  });
  test('identity unchanged: the address (PTY owner host), the host and the seat (mail · cells) stay as listed', () => {
    const out = logicalSpaceRows([OP, LOCAL_HAND, A, B, C]);
    expect(out.map((r) => [r.pane, r.remote ?? 'local', r.seat])).toEqual([
      ['p-op', 'local', 'OP'], ['p-h01', 'local', 'HAND-01'],
      ['hosta:w111/t1/p-HAND-21', 'hosta', 'HAND-21'], ['hostb:w222/t1/p-HAND-CC-1', 'hostb', 'HAND-CC-1'], ['hostc:w333/t1/p-HAND-AGY-4', 'hostc', 'HAND-AGY-4'],
    ]);
    expect(out.map((r) => r.wsId)).toEqual(['w-op', 'w-hnd', 'w-hnd', 'w-hnd', 'w-hnd']);
    expect(logicalSpaceRows([A, B]).map((r) => [r.wsId, r.workspace])).toEqual([['logical:HND', 'HND'], ['logical:HND', 'HND']]);
    // a herdr row (no space name) stays on its own host
    const herdr: PaneRow = { pane: 'herdr:w1/t1/p1', wsId: 'herdr:w1', workspace: '⇄herdr ops', title: 'x', state: 'idle', remote: 'herdr' };
    expect(logicalSpaceRows([herdr])[0]).toBe(herdr);
  });
});

describe('pool hands = every HAND-* name (seat-roles.yaml)', () => {
  test('HAND-07 · HAND-CC-1 · HAND-AGY-4 are pool hands; OP · ADMIN · BRD are not', () => {
    const policy = loadSeatRoles();
    expect(['HAND-07', 'HAND-CC-1', 'HAND-AGY-4', 'hand-21'].map((s) => isPoolHand(s, policy))).toEqual([true, true, true, true]);
    expect(['OP', 'ADMIN', 'BRD', 'JUD-3'].map((s) => isPoolHand(s, policy))).toEqual([false, false, false, false]);
    expect(policy.hands?.homeWorkspace).toBe('HND');
  });
});

const hands = { isHand: (s: string) => /^HAND-/u.test(s), home: 'HND' };
const st = (state: string) => ({ state, since: 1_000 });
const PANES = [
  { seat: 'OP', workspace: 'OP', host: 'hq', address: 'hq:w1/t1/p1', status: st('IDLE') },
  { seat: 'HAND-21', workspace: 'HND', host: 'hosta', address: 'hosta:w111/t1/p2', status: st('WORKING') },
  { seat: 'COS', workspace: 'SUP', host: 'hq', address: 'hq:w2/t1/p3', status: st('WORKING') },
  { seat: 'HAND-CC-1', host: 'hostb', address: 'hostb:w222/t1/p4', status: st('IDLE') },
  { seat: 'HAND-AGY-4', workspace: 'w333', address: 'hostc:w333/t1/p5', status: st('IDLE') },
];

describe('els status-board: one HND block, host as a column', () => {
  test('SPACE · SEAT · HOST columns; the three hosts\' hands sit together under HND', () => {
    expect(statusBoardLines(PANES, 61_000, { hands })).toEqual([
      'SPACE  SEAT        HOST   STATE    REASON  SINCE  MODEL  ADDRESS',
      'OP     OP          hq     IDLE     -       1m     -      hq:w1/t1/p1',
      'HND    HAND-21     hosta  WORKING  -       1m     -      hosta:w111/t1/p2',
      'HND    HAND-CC-1   hostb  IDLE     -       1m     -      hostb:w222/t1/p4',
      'HND    HAND-AGY-4  hostc  IDLE     -       1m     -      hostc:w333/t1/p5',
      'SUP    COS         hq     WORKING  -       1m     -      hq:w2/t1/p3',
    ]);
  });
  test('mbp and minih hands sit in the same HND block, each under its own host column', () => {
    const named = [
      { seat: 'HAND-01', workspace: 'HND', host: 'hq', address: 'hq:whnd/t1/p1', status: st('IDLE') },
      { seat: 'HAND-41', workspace: 'wmbp', host: 'mbp', address: 'mbp:wmbp/t1/p2', status: st('WORKING') },
      { seat: 'HAND-42', host: 'minih', address: 'minih:wminih/t1/p3', status: st('IDLE') },
    ];
    expect(statusBoardLines(named, 61_000, { hands })).toEqual([
      'SPACE  SEAT     HOST   STATE    REASON  SINCE  MODEL  ADDRESS',
      'HND    HAND-01  hq     IDLE     -       1m     -      hq:whnd/t1/p1',
      'HND    HAND-41  mbp    WORKING  -       1m     -      mbp:wmbp/t1/p2',
      'HND    HAND-42  minih  IDLE     -       1m     -      minih:wminih/t1/p3',
    ]);
    expect(filterPanesBySeatState(named, { ws: 'HND', hands }).map((p) => p.seat)).toEqual(['HAND-01', 'HAND-41', 'HAND-42']);
    expect(filterPanesBySeatState(named, { ws: 'HND', hands, host: 'minih' }).map((p) => p.seat)).toEqual(['HAND-42']);
  });
  test('--ws HND takes every host\'s hands · --host narrows to one host · without the rule the old table is unchanged', () => {
    expect(filterPanesBySeatState(PANES, { ws: 'HND', hands }).map((p) => p.seat)).toEqual(['HAND-21', 'HAND-CC-1', 'HAND-AGY-4']);
    expect(filterPanesBySeatState(PANES, { ws: 'HND', hands, host: 'HOSTB' }).map((p) => p.seat)).toEqual(['HAND-CC-1']);
    expect(filterPanesBySeatState(PANES, { host: 'hq' }).map((p) => p.seat)).toEqual(['OP', 'COS']);
    expect(boardSpaceOf(PANES[4]!)).toBe('w333');
    expect(statusBoardLines([PANES[0]!], 61_000)[0]).toBe('SEAT  STATE  REASON  SINCE  MODEL  ADDRESS');
  });
});

describe('eln fed snapshot: SPACE = HND for every host\'s hands · HOST column', () => {
  test('three hosts, one space', () => {
    const now = new Date('2026-12-02T04:00:00Z');
    const s = buildFedSnapshot({ now, installedSha: null, handsHome: 'HND', turns: null, errors: null, queues: null, mail: null, hands: null, blocks: null, unmeasured: [],
      panes: [
        { seat: 'OP', workspace: 'OP', host: 'hq', status: { state: 'IDLE' } },
        { seat: 'HAND-21', workspace: 'HND', host: 'hosta', status: { state: 'IDLE' } },
        { seat: 'HAND-CC-1', workspace: 'w222', host: 'hostb', status: { state: 'WORKING' } },
        { seat: 'HAND-AGY-4', host: 'hostc', status: { state: 'IDLE' } },
      ],
      pool: [
        { seat: 'HAND-21', home: 'OP', state: 'idle' }, { seat: 'HAND-CC-1', home: 'OP', state: 'working' }, { seat: 'HAND-AGY-4', home: 'OP', state: 'idle' },
      ],
    } as unknown as Parameters<typeof buildFedSnapshot>[0]);
    const bySeat = new Map(s.seats.map((r) => [r.seat, r]));
    expect(['HAND-21', 'HAND-CC-1', 'HAND-AGY-4'].map((k) => [bySeat.get(k)!.workspace, bySeat.get(k)!.host])).toEqual([['HND', 'hosta'], ['HND', 'hostb'], ['HND', 'hostc']]);
    expect([bySeat.get('OP')!.workspace, bySeat.get('OP')!.host]).toEqual(['OP', 'hq']);
    const text = formatSnapshot(s).split('\n');
    expect(text[1]!.startsWith('SEAT           ROLE   SPACE  HOST     PANE')).toBe(true);
    expect(text.find((l) => l.startsWith('HAND-CC-1 '))!.startsWith('HAND-CC-1      hand   HND    hostb    WORKING')).toBe(true);
  });
  test('mbp and minih hands read SPACE HND with their own host', () => {
    const now = new Date('2026-12-08T07:00:00Z');
    const s = buildFedSnapshot({ now, installedSha: null, handsHome: 'HND', turns: null, errors: null, queues: null, mail: null, hands: null, blocks: null, unmeasured: [],
      panes: [
        { seat: 'HAND-01', workspace: 'HND', host: 'hq', status: { state: 'IDLE' } },
        { seat: 'HAND-41', workspace: 'wmbp', host: 'mbp', status: { state: 'WORKING' } },
        { seat: 'HAND-42', host: 'minih', status: { state: 'IDLE' } },
      ],
      pool: [
        { seat: 'HAND-01', home: 'OP', state: 'idle' }, { seat: 'HAND-41', home: 'OP', state: 'working' }, { seat: 'HAND-42', home: 'OP', state: 'idle' },
      ],
    } as unknown as Parameters<typeof buildFedSnapshot>[0]);
    const bySeat = new Map(s.seats.map((r) => [r.seat, r]));
    expect(['HAND-01', 'HAND-41', 'HAND-42'].map((k) => [bySeat.get(k)!.workspace, bySeat.get(k)!.host])).toEqual([['HND', 'hq'], ['HND', 'mbp'], ['HND', 'minih']]);
    const text = formatSnapshot(s).split('\n');
    expect(text.find((l) => l.startsWith('HAND-41 '))!.startsWith('HAND-41        hand   HND    mbp      WORKING')).toBe(true);
    expect(text.find((l) => l.startsWith('HAND-42 '))!.startsWith('HAND-42        hand   HND    minih    IDLE')).toBe(true);
  });
});

describe('desktop agents list: each row says its logical space and its host', () => {
  test('two hosts\' HND hands read space HND, host = their own', () => {
    const listing = JSON.stringify({
      hosts: [{ name: 'hq', reach: 'local' }, { name: 'hosta', reach: 'up' }, { name: 'hostb', reach: 'up' }],
      workspaces: [{ id: 'w-hnd', name: 'HND' }], remoteWorkspaces: [], tabs: [],
      panes: [
        { reach: 'local', host: 'hq', pane: 'p-h01', tab: 't', address: 'w-hnd/t/p-h01', workspace: 'HND', title: 'HAND-01', seat: 'HAND-01', kind: 'eln', state: 'idle' },
        { reach: 'up', host: 'hosta', ws: 'w111', tab: 't1', pane: 'p1', address: 'hosta:w111/t1/p1', workspace: 'HND', title: 'HAND-21', seat: 'HAND-21', kind: 'eln', state: 'idle' },
        { reach: 'up', host: 'hostb', ws: 'w222', tab: 't1', pane: 'p1', address: 'hostb:w222/t1/p1', workspace: 'HND', title: 'HAND-CC-1', seat: 'HAND-CC-1', kind: 'eln', state: 'idle' },
      ],
    });
    const view = agentsListView(listing);
    expect(view.agents.map((r) => [r.seat, r.space, r.host])).toEqual([['HAND-01', 'HND', 'hq'], ['HAND-21', 'HND', 'hosta'], ['HAND-CC-1', 'HND', 'hostb']]);
  });
  test('local, mbp and minih hands read one space HND, each with its own host', () => {
    const listing = JSON.stringify({
      hosts: [{ name: 'hq', reach: 'local' }, { name: 'mbp', reach: 'up' }, { name: 'minih', reach: 'up' }],
      workspaces: [{ id: 'w-hnd', name: 'HND' }], remoteWorkspaces: [], tabs: [],
      panes: [
        { reach: 'local', host: 'hq', pane: 'p-h01', tab: 't', address: 'w-hnd/t/p-h01', workspace: 'HND', title: 'HAND-01', seat: 'HAND-01', kind: 'eln', state: 'idle' },
        { reach: 'up', host: 'mbp', ws: 'wmbp', tab: 't1', pane: 'p1', address: 'mbp:wmbp/t1/p1', workspace: 'HND', title: 'HAND-41', seat: 'HAND-41', kind: 'eln', state: 'idle' },
        { reach: 'up', host: 'minih', ws: 'wminih', tab: 't1', pane: 'p1', address: 'minih:wminih/t1/p1', workspace: 'HND', title: 'HAND-42', seat: 'HAND-42', kind: 'eln', state: 'idle' },
      ],
    });
    const view = agentsListView(listing);
    expect(view.agents.map((r) => [r.seat, r.space, r.host])).toEqual([['HAND-01', 'HND', 'hq'], ['HAND-41', 'HND', 'mbp'], ['HAND-42', 'HND', 'minih']]);
    expect(new Set(view.agents.map((r) => r.space))).toEqual(new Set(['HND']));
  });
});
