import { describe, expect, test } from 'bun:test';
import { filterAssignCandidates, type AssignCandidateHand } from './assign-candidate-filter.js';

describe('DSP-ASSIGN-SKIP-WIP-AND-LEASE-BLOCKED-1 assign/claim-for candidate filter', () => {
  test('feeds WIP-holding hand, lease-host-mismatch hand, and clean idle hand; keeps only the clean idle hand with exclusion reasons', () => {
    const wipHand: AssignCandidateHand = {
      seat: 'HAND-WIP-1',
      state: 'idle',
      host: 'host-alpha',
      leaseHost: 'host-alpha',
      cell: 'CELL-IN-FLIGHT',
      since: 100,
    };
    const leaseMismatchHand: AssignCandidateHand = {
      seat: 'HAND-LEASE-MISMATCH',
      state: 'idle',
      host: 'host-alpha',
      leaseHost: 'host-beta',
      since: 200,
    };
    const cleanHand: AssignCandidateHand = {
      seat: 'HAND-CLEAN-1',
      state: 'idle',
      host: 'host-alpha',
      leaseHost: 'host-alpha',
      since: 300,
    };

    const result = filterAssignCandidates([wipHand, leaseMismatchHand, cleanHand]);

    expect(result.candidates).toEqual([cleanHand]);
    expect(result.excluded).toHaveLength(2);
    expect(result.excluded.map((entry) => ({
      seat: entry.seat,
      code: entry.code,
    }))).toEqual([
      { seat: 'HAND-WIP-1', code: 'wip-held' },
      { seat: 'HAND-LEASE-MISMATCH', code: 'lease-host-mismatch' },
    ]);
    expect(result.excluded[0]!.reason).toContain('CELL-IN-FLIGHT');
    expect(result.excluded[1]!.reason).toContain('host-alpha');
    expect(result.excluded[1]!.reason).toContain('host-beta');
  });

  test('excludes WIP holders via activeLeases, wipCells, wipSeats, or claimedSeats and rejects active lease host mismatches', () => {
    const hands: AssignCandidateHand[] = [
      { seat: 'HAND-LEASE-WIP', state: 'idle', host: 'host-alpha' },
      { seat: 'HAND-EXTRA-WIP', state: 'idle', host: 'host-alpha', wipCells: ['PR-44010'] },
      { seat: 'HAND-CLAIMED', state: 'idle', host: 'host-alpha' },
      { seat: 'HAND-MAP-HOST-BAD', state: 'idle', host: 'Host-Beta' },
      { seat: 'HAND-NO-HOST', state: 'idle', leaseHost: 'host-gamma' },
      { seat: 'HAND-LEASE-ROW-BAD', state: 'idle', host: 'host-alpha' },
      { seat: 'HAND-HOST-CASE-MATCH', state: 'idle', host: 'HOST-ALPHA' },
    ];

    const result = filterAssignCandidates(hands, {
      claimedSeats: new Set(['hand-claimed']),
      activeLeases: [
        { seat: 'HAND-LEASE-WIP', cell: 'CELL-LEASED', assignment: { worker: 'HAND-LEASE-WIP', host: 'host-alpha' }, endedAt: null },
        { seat: 'HAND-LEASE-ROW-BAD', assignment: { worker: 'HAND-LEASE-ROW-BAD', host: 'host-delta' }, endedAt: null },
        { seat: 'HAND-ENDED-IGN', assignment: { worker: 'HAND-HOST-CASE-MATCH', host: 'host-omega' }, endedAt: '2026-12-09T00:00:00Z' },
      ],
      leaseHostBySeat: new Map([
        ['HAND-MAP-HOST-BAD', 'host-epsilon'],
        ['HAND-HOST-CASE-MATCH', 'host-alpha'],
      ]),
    });

    expect(result.candidates.map((hand) => hand.seat)).toEqual(['HAND-HOST-CASE-MATCH']);
    expect(result.excluded.map((entry) => [entry.seat, entry.code])).toEqual([
      ['HAND-LEASE-WIP', 'wip-held'],
      ['HAND-EXTRA-WIP', 'wip-held'],
      ['HAND-CLAIMED', 'wip-held'],
      ['HAND-MAP-HOST-BAD', 'lease-host-mismatch'],
      ['HAND-NO-HOST', 'lease-host-mismatch'],
      ['HAND-LEASE-ROW-BAD', 'lease-host-mismatch'],
    ]);
  });

  test('excludes judge, unobserved, non-idle, hinted, and dispatch-blocked hands cleanly', () => {
    const hands: AssignCandidateHand[] = [
      { seat: 'JUD-1', state: 'idle', judge: true },
      { seat: 'HAND-UNOBS', state: 'no-pane', unobserved: true, host: 'host-gamma' },
      { seat: 'HAND-WORKING', state: 'working' },
      { seat: 'HAND-HINTED', state: 'idle', host: 'host-alpha' },
      { seat: 'HAND-BLOCKED', state: 'idle', host: 'host-alpha' },
      { seat: 'HAND-OK', state: 'idle', host: 'host-alpha' },
    ];

    const result = filterAssignCandidates(hands, {
      hints: { 'CELL-1': { seat: 'hand-hinted' } },
      dispatchBlock: (hand) => (hand.seat === 'HAND-BLOCKED' ? 'wip-pr: PR #123' : null),
    });

    expect(result.candidates.map((hand) => hand.seat)).toEqual(['HAND-OK']);
    expect(result.excluded.map((entry) => [entry.seat, entry.code])).toEqual([
      ['JUD-1', 'judge-hand'],
      ['HAND-UNOBS', 'unobserved'],
      ['HAND-WORKING', 'not-idle'],
      ['HAND-HINTED', 'hinted'],
      ['HAND-BLOCKED', 'dispatch-blocked'],
    ]);
    expect(result.excluded.find((entry) => entry.seat === 'HAND-BLOCKED')?.reason).toBe('wip-pr: PR #123');
  });
});
