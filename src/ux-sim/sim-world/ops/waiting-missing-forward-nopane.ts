// Done when: HAND-03 and HAND-08 waiting on NO-PANE RES are directed to the address-book forward GUARDIAN.
// Done when: a no-answer RES address with automation GUARDIAN directs the wait to GUARDIAN.
// Done when: each forwarded wait opens a case owned by GUARDIAN and tells its hand to ask GUARDIAN.
// Done when: a NO-PANE RES without an address-book route remains a missing-party finding without a replacement.
import { join } from 'node:path';
import { detectWaitingOnMissing, syncWaitingCases, type PartyState } from '../../../fed-state/waiting-missing.js';
import { mailAddressBookFrom } from '../../../kit/mail-door/addresses.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAITING-MISSING-FORWARD-NOPANE',
  title: 'Missing-party waits follow address-book forwarding and automation owners',
  async run(ctx) {
    const now = new Date('2026-12-02T00:00:00Z');
    const policy = { idleMinutes: 120, requestWindowMinutes: 1440, caseSlaMinutes: 30, escalateTo: 'OP', sender: 'FED-SNAPSHOT' };
    const seats = new Map<string, PartyState>([['RES', { seat: 'RES', role: 'other', pane: 'NO-PANE', since: null }]]);
    const waits = [{ waiter: 'HAND-03', party: 'RES', via: 'block' }, { waiter: 'HAND-08', party: 'RES', via: 'block' }];
    const forwarded = detectWaitingOnMissing(waits, mailAddressBookFrom({ addresses: { RES: { forward: 'GUARDIAN' } } }), seats, now, policy);
    const automated = detectWaitingOnMissing(waits.slice(0, 1), mailAddressBookFrom({ addresses: { RES: { answer: 'none', automation: 'GUARDIAN', guide: 'Ask the guardian' } } }), seats, now, policy);
    const posts: Array<{ to: string; body: string }> = [];
    const root = join(ctx.universeRoot, 'waiting-cases');
    const result = syncWaitingCases(forwarded, { stateRoot: root, now, policy, coordinatorOf: () => 'TC', post: (_key, to, body) => { posts.push({ to, body }); return 1; } });
    const cases = readCases(root, 'waiting-on-missing-party').map(({ id, owner }) => ({ id, owner }));
    const notices = posts.filter((p) => p.to === 'HAND-03' || p.to === 'HAND-08').map((p) => ({ to: p.to, directed: p.body.includes('같은 질문을 GUARDIAN 에 다시 보낸다') }));
    const noRoute = detectWaitingOnMissing(waits.slice(0, 1), null, seats, now, policy);
    const checks = [
      { name: 'forwarded NO-PANE waits', actual: forwarded, expected: [
        { waiter: 'HAND-03', party: 'RES', via: ['block'], why: 'RES has no live pane (NO-PANE)', askInstead: 'GUARDIAN' },
        { waiter: 'HAND-08', party: 'RES', via: ['block'], why: 'RES has no live pane (NO-PANE)', askInstead: 'GUARDIAN' },
      ] },
      { name: 'automation owner', actual: automated, expected: [
        { waiter: 'HAND-03', party: 'RES', via: ['block'], why: 'nobody answers RES (address book) — Ask the guardian', askInstead: 'GUARDIAN' },
      ] },
      { name: 'case owner and hand notices', actual: { opened: result.opened, cases, notices }, expected: {
        opened: ['wait:HAND-03>RES', 'wait:HAND-08>RES'],
        cases: [{ id: 'wait:HAND-03>RES', owner: 'GUARDIAN' }, { id: 'wait:HAND-08>RES', owner: 'GUARDIAN' }],
        notices: [{ to: 'HAND-03', directed: true }, { to: 'HAND-08', directed: true }],
      } },
      { name: 'unrouted NO-PANE', actual: noRoute, expected: [
        { waiter: 'HAND-03', party: 'RES', via: ['block'], why: 'RES has no live pane (NO-PANE)' },
      ] },
    ];
    for (const check of checks) {
      ctx.recorder.event('waiting-missing.check', check);
      if (JSON.stringify(check.actual) !== JSON.stringify(check.expected)) {
        return { ok: false, reason: check.name, diff: `${check.name}: expected ${JSON.stringify(check.expected)}; got ${JSON.stringify(check.actual)}` };
      }
    }
    return { ok: true };
  },
}];
