// kit/els-idle — expected values are literals (rule 11): the pane shapes are copied from a real `els ls --json` (11-29 10:2x).
import { describe, expect, test } from 'bun:test';
import { idleSeatsFromPanes } from './index.js';

describe('idleSeatsFromPanes', () => {
  test('a space with an always-WORKING loops tab still yields its idle seat panes (the 11-29 never-fires shape)', () => {
    const panes = [
      { workspace: 'TC', title: 'TC', seat: 'TC', status: { state: 'WORKING', since: 1795915688894 } },
      { workspace: 'TC', title: 'HAND-A', seat: 'HAND-A', status: { state: 'IDLE', since: 1795915521567 } },
      { workspace: 'TC', title: 'HAND-B', seat: 'HAND-B', status: { state: 'WORKING', since: 1795915619274 } },
      { workspace: 'TC', title: '↻ loops (6)', seat: null, status: { state: 'WORKING', since: 1795915680601 } },
      { workspace: 'OP', title: '▦ fed-board', seat: null, status: { state: 'IDLE', since: 1795914963212 } },
      { workspace: 'OP', title: 'MK', seat: 'MK', status: { state: 'IDLE', since: 1795915684771 } },
      { workspace: null, title: 'OP · host', seat: null, status: null },
    ];
    expect(idleSeatsFromPanes(panes)).toEqual([
      { seat: 'HAND-A', sinceMs: 1795915521567 },
      { seat: 'MK', sinceMs: 1795915684771 },
    ]);
  });

  test('a seat with two panes is idle only when both are idle · since = the newer · unknown since stays unknown', () => {
    expect(idleSeatsFromPanes([
      { seat: 'jud', status: { state: 'IDLE', since: 1000 } },
      { seat: 'JUD', status: { state: 'IDLE', since: 3000 } },
      { seat: 'REVIEW-1', status: { state: 'IDLE', since: 1000 } },
      { seat: 'REVIEW-1', status: { state: 'WORKING', since: 2000 } },
      { seat: 'JUD-B', state: 'idle', status: null },
    ])).toEqual([
      { seat: 'JUD', sinceMs: 3000 },
      { seat: 'JUD-B', sinceMs: null },
    ]);
  });

  test('an els restart resets status.since — the pane\'s real last event (older) is the idle-since', () => {
    // HAND-ELN-TA 11-29: status.since = the 10:29:40 restart, lastEventAtMs = its last output 7 h earlier.
    expect(idleSeatsFromPanes([
      { seat: 'HAND-ELN-TA', lastEventAtMs: 1795891114360, status: { state: 'IDLE', since: 1795915780720 } },
      { seat: 'ADMIN', lastEventAtMs: 1795915900000, status: { state: 'IDLE', since: 1795915780720 } },
      { seat: 'HAND-C', lastEventAtMs: 1795891114360, status: { state: 'IDLE' } },
    ])).toEqual([
      { seat: 'HAND-ELN-TA', sinceMs: 1795891114360 },
      { seat: 'ADMIN', sinceMs: 1795915780720 },
      { seat: 'HAND-C', sinceMs: 1795891114360 },
    ]);
  });
});
