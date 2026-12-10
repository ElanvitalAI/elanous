import { describe, expect, test } from 'bun:test';
import {
  evaluateReadbackBusyHold,
  foldReadbackRepeats,
  shouldCheckReadbackNow,
} from './readback-busy-hold.js';

describe('readback busy-hold rule', () => {
  test('a hand with WIP mid-turn and held mail defers until turn boundary with incident=false', () => {
    const res = evaluateReadbackBusyHold({
      action: 'mail-seen',
      target: 'HAND-91',
      role: 'hand',
      wipCount: 1,
      midTurn: true,
      mailHeld: true,
    });
    expect(res).toEqual({
      decision: 'defer-until-turn-boundary',
      incident: false,
      closeWithoutIncident: true,
      reason: 'hand-wip-mid-turn',
    });
    expect(
      shouldCheckReadbackNow({
        action: 'mail-seen',
        target: 'HAND-91',
        role: 'hand',
        hasWip: true,
        midTurn: true,
        mailHeld: true,
      }),
    ).toBe(false);
  });

  test('a coordinator at or under N unread with held mail defers until turn boundary with incident=false', () => {
    for (const unreadCount of [0, 3, 5]) {
      const res = evaluateReadbackBusyHold({
        action: 'mail-seen',
        target: 'DSP',
        role: 'coordinator',
        midTurn: true,
        mailHeld: true,
        unreadCount,
        unreadLimit: 5,
      });
      expect(res).toEqual({
        decision: 'defer-until-turn-boundary',
        incident: false,
        closeWithoutIncident: true,
        reason: 'coordinator-unread-at-or-under-limit',
      });
    }
  });

  test('outside hold conditions preserves normal baseline evaluation (E1)', () => {
    expect(
      evaluateReadbackBusyHold({
        action: 'mail-seen',
        target: 'HAND-91',
        role: 'hand',
        wipCount: 0,
        midTurn: true,
        mailHeld: true,
      }),
    ).toEqual({
      decision: 'evaluate-normally',
      incident: true,
      closeWithoutIncident: false,
      reason: 'outside-hold-condition',
    });

    expect(
      evaluateReadbackBusyHold({
        action: 'mail-seen',
        target: 'HAND-91',
        role: 'hand',
        wipCount: 1,
        midTurn: false,
        mailHeld: true,
      }),
    ).toEqual({
      decision: 'evaluate-normally',
      incident: true,
      closeWithoutIncident: false,
      reason: 'outside-hold-condition',
    });

    expect(
      evaluateReadbackBusyHold({
        action: 'mail-seen',
        target: 'DSP',
        role: 'coordinator',
        midTurn: true,
        mailHeld: true,
        unreadCount: 6,
        unreadLimit: 5,
      }),
    ).toEqual({
      decision: 'evaluate-normally',
      incident: true,
      closeWithoutIncident: false,
      reason: 'outside-hold-condition',
    });
  });

  test('folds repeated evaluations for the same target into a single entry with 0 CROWN escalations', () => {
    const folded = foldReadbackRepeats([
      { action: 'mail-seen', target: 'HAND-91', role: 'hand', wipCount: 1, midTurn: true, mailHeld: true },
      { action: 'mail-seen', target: 'hand-91', role: 'hand', wipCount: 1, midTurn: true, mailHeld: true },
      { action: 'mail-seen', target: 'HAND-91', role: 'hand', wipCount: 1, midTurn: true, mailHeld: true },
      { action: 'mail-seen', target: 'DSP', role: 'coordinator', midTurn: false, mailHeld: true, unreadCount: 2, unreadLimit: 5 },
    ]);
    expect(folded).toEqual([
      {
        key: 'mail-seen:HAND-91',
        action: 'mail-seen',
        target: 'HAND-91',
        count: 3,
        decision: 'defer-until-turn-boundary',
        incident: false,
        closeWithoutIncident: true,
        crownEscalations: 0,
      },
      {
        key: 'mail-seen:DSP',
        action: 'mail-seen',
        target: 'DSP',
        count: 1,
        decision: 'defer-until-turn-boundary',
        incident: false,
        closeWithoutIncident: true,
        crownEscalations: 0,
      },
    ]);
  });
});
