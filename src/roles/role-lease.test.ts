import { describe, expect, test } from 'bun:test';
import { nextAccept, nextClaim, nextHandoff, nextRevert, parseRoleLease } from './role-lease.js';

describe('control primary role lease', () => {
  test('claim, handoff, accept and revert advance document fencing generation', () => {
    const claim = nextClaim({ kind: 'absent' }, 'mbp', 100);
    expect(claim).toEqual({ holder: 'mbp', generation: 1, state: 'held', renewedAt: 100 });
    const handingOff = nextHandoff(claim, 'mbp', 'msb1', 200);
    expect(handingOff).toEqual({ holder: 'msb1', generation: 2, state: 'handing-off', from: 'mbp', renewedAt: 200 });
    expect(nextAccept(handingOff, 'msb1', 300)).toEqual({ holder: 'msb1', generation: 3, state: 'held', renewedAt: 300 });
    expect(nextRevert(handingOff, 300)).toEqual({ holder: 'mbp', generation: 3, state: 'held', renewedAt: 300 });
  });

  test('non-holder handoff and wrong recipient or already-held acceptance are rejected', () => {
    const held = nextClaim({ kind: 'absent' }, 'mbp', 100);
    const pending = nextHandoff(held, 'mbp', 'msb1', 200);
    expect(() => nextHandoff(held, 'msb1', 'mbp')).toThrow();
    expect(() => nextAccept(pending, 'mbp')).toThrow();
    expect(() => nextAccept(held, 'mbp')).toThrow();
    expect(() => nextClaim({ kind: 'present', doc: held }, 'msb1')).toThrow();
    expect(() => nextRevert(held)).toThrow();
  });

  test('malformed lease is unmeasured rather than absent; accepted document has no from', () => {
    expect(parseRoleLease('')).toEqual({ kind: 'unmeasured', why: 'empty lease body' });
    expect(parseRoleLease('{')).toMatchObject({ kind: 'unmeasured' });
    expect(parseRoleLease(JSON.stringify({ holder: 'msb1', generation: 3, state: 'held', from: 'mbp', renewedAt: 123 }))).toMatchObject({ kind: 'unmeasured' });
    expect(parseRoleLease(JSON.stringify(nextAccept(nextHandoff(nextClaim({ kind: 'absent' }, 'mbp'), 'mbp', 'msb1'), 'msb1')))).toMatchObject({ kind: 'present', doc: { holder: 'msb1', state: 'held', generation: 3 } });
  });
});
