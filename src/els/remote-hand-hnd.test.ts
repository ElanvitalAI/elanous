// REMOTE-HAND-HND-POOL (대표 11-30 09:4x) — remote hand rows: the origin's seat for a `zsh -lc … exec eln` pane · HQ's seat fallback
// and space name · the side list homes a remote row by its space name and draws the display name. Expectations are literals.
import { describe, expect, test } from 'bun:test';
import { shellExecsAgent } from './pane-seat-identity.js';
import { remoteSeatOf } from './federation.js';
import { parseRemoteRows } from './attach-view.js';
import { agentEntry } from './agent-entry.js';
import { layoutSpaceList } from './space-tabs-view.js';

const DOOR = ['/bin/zsh', '-lc', 'export PATH=/u/seats/HAND-21/.hq-bin:$HOME/.local/share/elanous/bin:$PATH ELANOUS_TRACK=HAND-21 ELANOUS_HQ_ELN=/u/seats/HAND-21/.hq-bin/eln; exec eln'];

describe('shellExecsAgent (origin seat of a wrapped agent)', () => {
  test('the remote hand door and other agent wrappers are agents', () => {
    expect(shellExecsAgent(DOOR)).toBe(true);
    expect(shellExecsAgent(['/bin/bash', '-c', 'cd /x && exec /usr/local/bin/codex -p seat'])).toBe(true);
    expect(shellExecsAgent(['zsh', '-c', 'exec claude --resume abc'])).toBe(true);
  });
  test('a terminal stays a terminal', () => {
    expect(shellExecsAgent(['/bin/zsh'])).toBe(false);
    expect(shellExecsAgent(['/bin/zsh', '-l'])).toBe(false);
    expect(shellExecsAgent(['/bin/zsh', '-lc', 'echo exec eln'])).toBe(false);
    expect(shellExecsAgent(['/bin/zsh', '-lc', 'exec eln; exec zsh'])).toBe(false);
    expect(shellExecsAgent(['/bin/zsh', '-lc', 'exec vim'])).toBe(false);
  });
});

describe('remoteSeatOf (HQ side)', () => {
  test('origin seat wins · seat folder of an agent pane · a terminal in a seat folder has none', () => {
    expect(remoteSeatOf({ seat: 'HAND-21', cwd: '/u/seats/HAND-99', kind: 'eln' })).toEqual({ seat: 'HAND-21' });
    expect(remoteSeatOf({ seat: null, cwd: '/u/seats/HAND-21', kind: 'eln' })).toEqual({ seat: 'HAND-21' });
    expect(remoteSeatOf({ cwd: '/u/seats/hand-25/', kind: 'codex' })).toEqual({ seat: 'HAND-25' });
    expect(remoteSeatOf({ seat: null, cwd: '/u/seats/HAND-21', kind: 'shell' })).toEqual({ seat: null });
    expect(remoteSeatOf({ cwd: '/u/seats/HAND-21/work', kind: 'eln' })).toEqual({});
    expect(remoteSeatOf({ seat: 'bad seat', cwd: '/tmp', kind: 'eln' })).toEqual({});
  });
});

const listing = (withSpace: boolean) => JSON.stringify({ hosts: [], workspaces: [], remoteWorkspaces: [], tabs: [], panes: [
  { reach: 'up', host: 'hosta', ws: 'w29', tab: 't1', pane: 'p1', address: 'hosta:w29/t1/p1', title: 'HAND-21', seat: 'HAND-21', kind: 'eln', cwd: '/u/seats/HAND-21', state: 'idle', ...(withSpace ? { workspace: 'HND' } : {}) },
  { reach: 'up', host: 'herdr', ws: 'w1A', tab: 't1', pane: 'p1', address: 'herdr:w1A/t1/p1', title: 'OP · main', seat: 'OP', state: 'idle' },
] });

describe('parseRemoteRows (space name · seat)', () => {
  test('the origin space name · the hands home for an older origin · no seat on herdr rows', () => {
    const [named, herdr] = parseRemoteRows(listing(true));
    expect([named!.workspace, named!.remoteSpace, named!.seat]).toEqual(['⇄hosta HND', 'HND', 'HAND-21']);
    expect([herdr!.seat, herdr!.remoteSpace]).toEqual([undefined, undefined]);
    const [old] = parseRemoteRows(listing(false), { isHand: (s) => /^HAND-\d\d$/.test(s), home: 'HND' });
    expect([old!.workspace, old!.remoteSpace]).toEqual(['⇄hosta HND', 'HND']);
    const [bare] = parseRemoteRows(listing(false));
    expect([bare!.workspace, bare!.remoteSpace]).toEqual(['⇄hosta w29', undefined]);
  });
});

describe('side list (remote hands under HND · display names)', () => {
  test('a remote row whose space is HND joins the local HND band', () => {
    const rows = [
      { pane: 'p0', wsId: 'whnd', workspace: 'HND', title: 'HAND-01', state: 'idle', seat: 'HAND-01', display: 'HAND-01', agent: 'eln' },
      { pane: 'hosta:w29/t1/p1', wsId: 'hosta:w29', workspace: '⇄hosta HND', title: 'HAND-21', state: 'idle', seat: 'HAND-21', remote: 'hosta', remoteSpace: 'HND', display: '🛰️ HAND-21 · hosta', agent: 'eln' },
    ];
    const lines = layoutSpaceList(rows, undefined, 60, 40).lines.map((l) => l.replace(/\u001b\[[0-9;]*m/gu, '').trimEnd());
    const band = lines.findIndex((l) => /^ ⌄ HND +2$/u.test(l));
    const underHnd = band < 0 ? [] : lines.slice(band + 1);
    expect(lines.some((l) => /^ [⌄›] (HOSTA|HAND) /.test(l))).toBe(false);
    expect(underHnd.some((l) => l.includes('🛰️ HAND-21 · hosta'))).toBe(true);
  });
  test('agentEntry: the display name replaces the id and the «⇄host» marks', () => {
    expect(agentEntry({ name: 'HAND-21@hosta', title: 'HAND-21', groupSpace: 'HND', remote: 'hosta', display: '🛰️ HAND-21 · hosta' }, 0).head).toBe('🛰️ HAND-21 · hosta');
    expect(agentEntry({ name: 'HAND-21@hosta', title: 'HAND-21', groupSpace: 'HND', remote: 'hosta', display: '🛰️ HAND-21 · hosta' }, 0).detail).toBe('');
  });
});
