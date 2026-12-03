import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mailAddressBookFrom } from '../kit/mail-door/addresses.js';
import { detectWaitingOnMissing, syncWaitingCases, type PartyState } from './waiting-missing.js';

const now = new Date('2026-12-02T00:00:00Z');
const policy = { idleMinutes: 120, requestWindowMinutes: 1440, caseSlaMinutes: 30, escalateTo: 'OP', sender: 'FED-SNAPSHOT' };
const seats = new Map<string, PartyState>([['RES', { seat: 'RES', role: 'other', pane: 'NO-PANE', since: null }]]);
const waits = [{ waiter: 'HAND-03', party: 'RES', via: 'block' }, { waiter: 'HAND-08', party: 'RES', via: 'block' }];

describe('waiting on a forwarded missing address', () => {
  test('forward override names the real owner for both hands', () => {
    const book = mailAddressBookFrom({ addresses: { RES: { forward: 'GUARDIAN' } } });
    expect(detectWaitingOnMissing(waits, book, seats, now, policy)).toEqual([
      { waiter: 'HAND-03', party: 'RES', via: ['block'], why: 'RES has no live pane (NO-PANE)', askInstead: 'GUARDIAN' },
      { waiter: 'HAND-08', party: 'RES', via: ['block'], why: 'RES has no live pane (NO-PANE)', askInstead: 'GUARDIAN' },
    ]);
  });
  test('automation is named when the address has no answer', () => {
    const book = mailAddressBookFrom({ addresses: { RES: { answer: 'none', automation: 'GUARDIAN', guide: 'Ask the guardian' } } });
    expect(detectWaitingOnMissing(waits.slice(0, 1), book, seats, now, policy)).toEqual([
      { waiter: 'HAND-03', party: 'RES', via: ['block'], why: 'nobody answers RES (address book) — Ask the guardian', askInstead: 'GUARDIAN' },
    ]);
  });
  test('case synchronization tells the hand to ask the forwarded owner', () => {
    const root = mkdtempSync(join(tmpdir(), 'wait-forward-'));
    try {
      const book = mailAddressBookFrom({ addresses: { RES: { forward: 'GUARDIAN' } } });
      const posts: Array<{ to: string; body: string }> = [];
      const findings = detectWaitingOnMissing(waits.slice(0, 1), book, seats, now, policy);
      const result = syncWaitingCases(findings, { stateRoot: root, now, policy, coordinatorOf: () => 'TC',
        post: (_key, to, body) => { posts.push({ to, body }); return 1; } });
      expect(result.opened).toEqual(['wait:HAND-03>RES']);
      expect(posts.find((post) => post.to === 'HAND-03')?.body.includes('같은 질문을 GUARDIAN 에 다시 보낸다')).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('without a route the existing no-pane finding is unchanged', () => {
    expect(detectWaitingOnMissing(waits.slice(0, 1), null, seats, now, policy)).toEqual([
      { waiter: 'HAND-03', party: 'RES', via: ['block'], why: 'RES has no live pane (NO-PANE)' },
    ]);
  });
});
