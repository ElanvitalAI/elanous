// ELS-MASTER-TABS · ELS-CLAUDE-OP-MASTER (대표 12-01 13:0x). Every expectation is an independent literal.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { createElsCore, type ElsPty } from './core.js';
import { emptyJournal, type SpaceJournal } from './space.js';
import { masterRank, masterTabsPolicyFrom, MASTER_TABS_POLICY_FILE } from './master-tabs.js';
import { buildTabRow, layoutSpaceList, type SpaceTabRow } from './space-tabs-view.js';
import { claudeOpMasterSeat } from './claude-op-master.js';
import { authorizeRequest } from './server-auth.js';
import { claudeOpMasterPeer, type ProcInfo } from '../proxy/proxy-identity.js';
import { SEAT_FOLDERS } from '../msg/trust-defaults.js';

const fakePty = (id: string): ElsPty => ({
  id, isAlive: () => true, write: () => {}, writeAll: async () => {}, bracketedPasteEnabled: () => true,
  renderScreen: async () => '', onExit: () => {}, kill: () => {},
});

function owner(initial: SpaceJournal = emptyJournal()) {
  let stored = initial;
  let n = 0;
  const core = createElsCore({ load: () => stored, save: (journal) => { stored = journal; }, spawn: () => fakePty(`pty_${++n}`) });
  return { core, stored: () => stored };
}

const listed = (core: ReturnType<typeof createElsCore>) => JSON.parse(core.list().message) as {
  tabs: Array<{ id: string; label: string; master?: true }>; panes: Array<{ pane: string; title: string; master?: true }>;
};

test('policy file declares the master seats [DIRECTOR, OP, CLAUDE-OP], the «★ master» badge and a 30 s verdict window; a malformed pack throws', () => {
  const policy = masterTabsPolicyFrom(parseYaml(readFileSync(MASTER_TABS_POLICY_FILE, 'utf8')));
  expect(policy.seats).toEqual(['DIRECTOR', 'OP', 'CLAUDE-OP']);
  expect(policy.badge).toBe('★ master');
  expect(policy.peerCacheSec).toBe(30);
  expect(() => masterTabsPolicyFrom('nope')).toThrow('not a map');
  expect(() => masterTabsPolicyFrom({ master_seats: ['OP', 'bad word'], badge: 'x', master_peer_cache_sec: 1 })).toThrow('master_seats');
  expect(() => masterTabsPolicyFrom({ master_seats: ['OP'], badge: 'x', master_peer_cache_sec: -1 })).toThrow('master_peer_cache_sec');
});

test('masterRank: the label or the seat names a master (whole word, any case); a hand, a near name or a worker child does not', () => {
  const policy = { seats: ['OP', 'CLAUDE-OP'], badge: '★ master', peerCacheSec: 30 };
  expect(masterRank({ label: 'OP' }, policy)).toBe(0);
  expect(masterRank({ label: 'claude-op' }, policy)).toBe(1);
  expect(masterRank({ label: 'terra', seat: 'OP' }, policy)).toBe(0);
  expect(masterRank({ label: 'CLAUDE-OP', seat: 'OP' }, policy)).toBe(1);
  expect(masterRank({ label: 'OP-H-1' }, policy)).toBeUndefined();
  expect(masterRank({ label: 'TC', seat: 'TC' }, policy)).toBeUndefined();
  expect(masterRank({ label: 'OP', parentPane: 'p_parent' }, policy)).toBeUndefined();
});

test('els ls: OP then CLAUDE-OP lead their space (master flag on rows and tabs), after new tabs and after a restart', () => {
  const t = owner();
  expect(t.core.start()).toBeUndefined();
  for (const title of ['TC', 'CLAUDE-OP', 'HND', 'OP']) expect(t.core.newPane({ ws: 'HQ', cwd: '/work', command: ['sh'], title }).exitCode).toBe(0);
  const first = listed(t.core);
  expect(first.panes.map((row) => row.title)).toEqual(['OP', 'CLAUDE-OP', 'TC', 'HND']);
  expect(first.panes.map((row) => row.master === true)).toEqual([true, true, false, false]);
  expect(first.tabs.map((tab) => tab.label)).toEqual(['OP', 'CLAUDE-OP', 'TC', 'HND']);
  expect(first.tabs.map((tab) => tab.master === true)).toEqual([true, true, false, false]);
  // A tab added later lands after them, not before.
  expect(t.core.newPane({ ws: 'HQ', cwd: '/work', command: ['sh'], title: 'NEW' }).exitCode).toBe(0);
  expect(listed(t.core).panes.map((row) => row.title)).toEqual(['OP', 'CLAUDE-OP', 'TC', 'HND', 'NEW']);
  // The journal's own order is untouched (the order is derived, nothing to repair) — and a restart lists the same.
  expect(t.stored().tabs.map((tab) => tab.label)).toEqual(['TC', 'CLAUDE-OP', 'HND', 'OP', 'NEW']);
  const again = owner(t.stored());
  again.core.start();
  expect(listed(again.core).panes.map((row) => row.title)).toEqual(['OP', 'CLAUDE-OP', 'TC', 'HND', 'NEW']);
});

const row = (pane: string, title: string, extra: Partial<SpaceTabRow> = {}): SpaceTabRow =>
  ({ pane, wsId: 'w1', workspace: 'HQ', title, state: 'idle', ...extra });

test('tab row and agents panel draw «★ master» after a master tab\'s name; an ordinary tab has no badge', () => {
  const rows = [row('p1', 'OP', { master: true, seat: 'OP' }), row('p2', 'CLAUDE-OP', { master: true }), row('p3', 'TC', { seat: 'TC', state: 'working' })];
  const tabRow = buildTabRow(rows, 'p1', 200);
  expect(tabRow.line).toContain('OP ★ master');
  expect(tabRow.line).toContain('CLAUDE-OP ★ master');
  expect(tabRow.line).not.toContain('TC ★ master');
  // Agents panel: masters head the group even when another seat is working (status rank would put it first).
  const lines = layoutSpaceList(rows, 'p1', 60, 30).lines.join('\n');
  expect(lines).toContain('★ master');
  const at = (name: string) => lines.indexOf(name);
  expect(at('CLAUDE-OP')).toBeGreaterThan(-1);
  expect(at('TC ')).toBeGreaterThan(at('CLAUDE-OP'));
});

test('Claude OP master seat: verified outside every pane or under an OP pane → the OP seat; under a hand pane or unverified → nothing', () => {
  const verified = { grantId: 'session-4242-123456789012', live: () => true };
  expect(claudeOpMasterSeat({ verified, underPane: false })?.seat).toBe('OP');
  expect(claudeOpMasterSeat({ verified, underPane: false })?.pane).toBe('claude-op:session-4242');
  expect(claudeOpMasterSeat({ verified, underPane: true, ancestorPaneSeat: 'OP' })?.seat).toBe('OP');
  expect(claudeOpMasterSeat({ verified, underPane: true, ancestorPaneSeat: 'HAND-A' })).toBeUndefined();
  expect(claudeOpMasterSeat({ verified, underPane: true, ancestorPaneSeat: null })).toBeUndefined();
  expect(claudeOpMasterSeat({ verified: undefined, underPane: false })).toBeUndefined();
});

test('the OP-verified peer passes the doors a Claude OP needed: tab rename, move, input, coordinator, seat set OP; a hand peer stays refused', () => {
  const opPeer = { kind: 'peer' as const, pid: 4242, pane: 'claude-op:session-4242', seat: 'OP', uid: 501 };
  const hand = { kind: 'peer' as const, pid: 77, pane: 'p_hand', seat: 'HAND-A', uid: 501 };
  expect(authorizeRequest(opPeer, { op: 'seat-set', seat: 'OP' } as never, undefined, undefined).allow).toBe(true);
  expect(authorizeRequest(hand, { op: 'seat-set', seat: 'OP' } as never, undefined, undefined).allow).toBe(false);
  expect(authorizeRequest(opPeer, { op: 'move-tab', tab: 't1', ws: 'w2' } as never, undefined, undefined).allow).toBe(true);
  expect(authorizeRequest(hand, { op: 'move-tab', tab: 't1', ws: 'w2' } as never, undefined, undefined).allow).toBe(false);
  expect(authorizeRequest(opPeer, { op: 'coordinator', ws: 'w1', seat: 'TC' } as never, undefined, undefined).allow).toBe(true);
});

const P = (pid: number, ppid: number, name: string): ProcInfo => ({ pid, ppid, uid: 501, start: `${pid}:7`, name });

test('claudeOpMasterPeer: the recognised Claude OP session verifies once (one audit row), live follows the Claude Code runtime', () => {
  const root = mkdtempSync(join(tmpdir(), 'els-master-'));
  try {
    const table = new Map([P(910, 820, 'bun'), P(820, 1, '2.1.331')].map((p) => [p.pid, p] as const));
    const probe = { names: (pid: number) => (pid === 820 ? ['claude'] : []), cwd: (pid: number) => (pid === 820 ? join('/home-x', SEAT_FOLDERS, 'OP') : '/tmp') };
    const peer = claudeOpMasterPeer({ pid: 910, expectStart: '910:7', stateRoot: root, lookup: (pid) => table.get(pid), session: probe, now: 1_800_000_000_000 });
    expect(peer?.grantId).toBe('session-820-8207');
    expect(peer?.live()).toBe(true);
    // Cached: a second call in the window writes no second row.
    claudeOpMasterPeer({ pid: 910, expectStart: '910:7', stateRoot: root, lookup: (pid) => table.get(pid), session: probe, now: 1_800_000_001_000 });
    const rows = readFileSync(join(root, 'proxy', 'audit.jsonl'), 'utf8').trim().split('\n');
    expect(rows.length).toBe(1);
    expect(JSON.parse(rows[0]!).target).toBe('els-master');
    table.delete(820);
    expect(peer?.live()).toBe(false);
    // Another seat folder (a hand's Claude Code) is never the master.
    const other = { ...probe, cwd: () => join('/home-x', SEAT_FOLDERS, 'TC') };
    expect(claudeOpMasterPeer({ pid: 911, expectStart: '911:7', stateRoot: root, lookup: (pid) => new Map([P(911, 821, 'bun'), P(821, 1, 'claude')].map((p) => [p.pid, p] as const)).get(pid), session: other, now: 1_800_000_000_000 })).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
