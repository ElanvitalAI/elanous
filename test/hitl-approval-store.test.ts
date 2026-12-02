// APPROVAL-ONE-CARD-MANY-SURFACES — the single answer door over the sim world.
//
// DESKTOP-APP.md §8: «같은 승인 id 가 세 표면에 · 먼저 온 답 하나 · 두 번째 거부».
// The three surfaces — TUI, web/desktop (PWA), Telegram — each deliver an
// answer for the SAME approval id through the HitlApprovalStore. Machine keys
// are refused; the first authenticated human answer wins; the second is
// refused even with a valid token. There is no default verifier: the race
// tests inject the verifier the real surfaces would supply. Expectations are typed out (OP rule 11).
import { describe, expect, test } from 'bun:test';
import { HitlApprovalStore } from '../src/hitl/store.js';
import { SimDesktopFixture } from './fixtures/sim-desktop-fixture.js';

const HUMAN = 'owner-key:sim-human-1';
/** Stands in for the trusted human verifier a real surface would supply. */
const trustSimHuman = (token: string): boolean => token === HUMAN;

describe('HitlApprovalStore — APPROVAL-ONE-CARD-MANY-SURFACES', () => {
  test('the same approval id is answerable from three surfaces — first answer wins, second is refused', () => {
    const world = new SimDesktopFixture();
    world.approval('approval-1', 'echo safe');
    const store = new HitlApprovalStore(trustSimHuman);

    // Surface 1: TUI answers first.
    const tui = store.answerRequest({ approvalId: 'approval-1', answer: true, surface: 'tui', token: HUMAN });
    expect(tui).toEqual({ accepted: true, answer: true, surface: 'tui' });

    // Surface 2: PWA answers second — refused, even with a valid human token.
    const pwa = store.answerRequest({ approvalId: 'approval-1', answer: false, surface: 'web', token: HUMAN });
    expect(pwa).toEqual({ accepted: false, reason: 'already-answered' });

    // Surface 3: Telegram third — also refused.
    const telegram = store.answerRequest({ approvalId: 'approval-1', answer: true, surface: 'telegram', token: HUMAN });
    expect(telegram).toEqual({ accepted: false, reason: 'already-answered' });

    // The winner answer is the TUI one; the world clears ✋ on decision.
    expect(store.settled('approval-1')).toEqual({ answer: true, surface: 'tui' });
    world.approve('approval-1');
    expect(world.readEvents()).toEqual([
      { type: 'approval.requested', id: 'approval-1', command: 'echo safe' },
      { type: 'approval.approved', id: 'approval-1' },
    ]);
  });

  test('a machine token is refused before the id is even considered — the card stays pending', () => {
    const world = new SimDesktopFixture();
    world.approval('approval-2', 'echo unsafe');
    const store = new HitlApprovalStore(trustSimHuman);

    const machine = store.answerRequest({ approvalId: 'approval-2', answer: true, surface: 'web', token: 'machine-key:sim-agent-9' });
    expect(machine).toEqual({ accepted: false, reason: 'invalid-token' });

    // Nothing settled: the approval is still asking in the world.
    expect(store.settled('approval-2')).toBeUndefined();
    const view = JSON.parse(world.federatedList()) as { panes: { status: { state: string; reason?: string } }[] };
    expect(view.panes[0]!.status.state).toBe('WAITING_APPROVAL');
    expect(view.panes[0]!.status.reason).toBe('APPROVAL_PENDING');
  });

  test('the verifier is always the caller\'s: an empty token is refused even by a permissive verifier', () => {
    const store = new HitlApprovalStore(() => true);
    expect(store.answerRequest({ approvalId: 'approval-4', answer: true, surface: 'tui', token: '' })).toEqual({ accepted: false, reason: 'invalid-token' });
    expect(store.settled('approval-4')).toBeUndefined();
  });

  test('a rejection can also be the winning first answer; a later approve is refused', () => {
    const world = new SimDesktopFixture();
    world.approval('approval-3', 'echo refused');
    const store = new HitlApprovalStore(trustSimHuman);

    const telegram = store.answerRequest({ approvalId: 'approval-3', answer: false, surface: 'telegram', token: HUMAN });
    expect(telegram).toEqual({ accepted: true, answer: false, surface: 'telegram' });
    expect(store.answerRequest({ approvalId: 'approval-3', answer: true, surface: 'web', token: HUMAN }))
      .toEqual({ accepted: false, reason: 'already-answered' });

    world.reject('approval-3');
    expect(world.readEvents()).toEqual([
      { type: 'approval.requested', id: 'approval-3', command: 'echo refused' },
      { type: 'approval.rejected', id: 'approval-3' },
    ]);
  });

  test('custom authFn: only the injected verifier decides what is human', () => {
    const store = new HitlApprovalStore((token) => token === 'person:abc');
    expect(store.answerRequest({ approvalId: 'a4', answer: true, surface: 'tui', token: 'person:abc' }))
      .toEqual({ accepted: true, answer: true, surface: 'tui' });
    expect(store.answerRequest({ approvalId: 'a5', answer: true, surface: 'tui', token: 'owner-key:x' }))
      .toEqual({ accepted: false, reason: 'invalid-token' });
  });

  test('two different approval ids each keep their own first answer (no cross-id refusal)', () => {
    const store = new HitlApprovalStore(trustSimHuman);
    expect(store.answerRequest({ approvalId: 'a', answer: true, surface: 'web', token: HUMAN }).accepted).toBe(true);
    expect(store.answerRequest({ approvalId: 'b', answer: false, surface: 'telegram', token: HUMAN }).accepted).toBe(true);
    expect(store.settled('a')).toEqual({ answer: true, surface: 'web' });
    expect(store.settled('b')).toEqual({ answer: false, surface: 'telegram' });
  });
});
