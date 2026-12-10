import { describe, expect, test } from 'bun:test';
import {
  MINIH_LEDGER_LIMITATION,
  minihLedgerLimitation,
  pairOncePerTick,
  type PairingCandidate,
} from './dsp-assign-pairing-fail-pairing.js';

const hand = (seat: string) => ({ seat });

describe('DSP-ASSIGN-PAIRING-FAIL-2', () => {
  test('a hand is paired at most once per tick; a second pick is deferred, not failed', () => {
    const candidates: PairingCandidate[] = [
      { hand: hand('HAND-A'), cellId: 'RDY-1', pick: 'assign' },
      { hand: hand('HAND-A'), cellId: 'RDY-1', pick: 'brain' },
      { hand: hand('hand-a'), cellId: 'RDY-1', pick: 'voice' },
      { hand: hand('HAND-B'), cellId: 'RDY-2', pick: 'assign' },
    ];
    const out = pairOncePerTick(candidates);
    expect(out.filter(row => row.kind === 'paired').map(row => row.seat)).toEqual(['HAND-A', 'HAND-B']);
    const deferred = out.filter(row => row.kind === 'deferred');
    expect(deferred).toEqual([
      { kind: 'deferred', seat: 'HAND-A', cellId: 'RDY-1', pick: 'brain', why: 'already-paired-this-tick' },
      { kind: 'deferred', seat: 'HAND-A', cellId: 'RDY-1', pick: 'voice', why: 'already-paired-this-tick' },
    ]);
    expect(out.some(row => 'failed' in row)).toBe(false);
  });

  test('minih HQ ledger unreachable stays pinned as readback-failed', () => {
    expect(minihLedgerLimitation({ host: 'minih', msgList: null })).toEqual({
      pinned: true,
      why: MINIH_LEDGER_LIMITATION,
    });
    expect(minihLedgerLimitation({ host: 'mshq', msgList: null })).toBeNull();
    expect(minihLedgerLimitation({ host: 'minih', msgList: ['hint'] })).toBeNull();
  });
});
