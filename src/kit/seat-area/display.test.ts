// REMOTE-HAND-HND-POOL ③ — seat-roles.yaml `display` (the shipped file) and the template rules. Expected names are literals.
import { describe, expect, test } from 'bun:test';
import { loadSeatRoles, parseSeatRoles } from './index.js';
import { isGeneralHand, seatDisplayName } from './display.js';

const base = 'version: 1\nnaming:\n  hand: { prefix: HAND, digits: 2 }\n  judge: { prefix: JUD }\n';

describe('seat display names (shipped seat-roles.yaml)', () => {
  const policy = loadSeatRoles();
  test('a local hand · a remote hand · a remote non-hand seat · a local non-hand seat', () => {
    expect(seatDisplayName('HAND-07', undefined, policy)).toBe('🖐️ HAND-07');
    expect(seatDisplayName('hand-21', 'hosta', policy)).toBe('🛰️ HAND-21 · hosta');
    expect(seatDisplayName('HAND-25', 'HOSTB', policy)).toBe('🛰️ HAND-25 · hostb');
    expect(seatDisplayName('TC-H-REMOTE-1', 'hostb', policy)).toBe('TC-H-REMOTE-1 · hostb');
    expect(seatDisplayName('OP', undefined, policy)).toBeUndefined();
    expect(seatDisplayName('COS', undefined, policy)).toBeUndefined();
    expect(seatDisplayName('JUD-3', undefined, policy)).toBeUndefined();
  });
  test('the hands home and the hand name rule', () => {
    expect(policy.hands?.homeWorkspace).toBe('HND');
    expect(isGeneralHand('HAND-21', policy)).toBe(true);
    expect(isGeneralHand('HAND-TUI-E', policy)).toBe(false);
    expect(isGeneralHand('JUD-3', policy)).toBe(false);
  });
});

describe('display templates', () => {
  test('absent display = plain ids', () => {
    expect(seatDisplayName('HAND-07', undefined, parseSeatRoles(base))).toBeUndefined();
  });
  test('no seat.remote = a remote non-hand seat stays plain', () => {
    const p = parseSeatRoles(`${base}display:\n  hand: { local: "H {seat}", remote: "R {seat} @ {host}" }\n`);
    expect(seatDisplayName('HAND-01', 'hostb', p)).toBe('R HAND-01 @ hostb');
    expect(seatDisplayName('TC', 'hostb', p)).toBeUndefined();
  });
  test('refused: no {seat} · {host} on a local template · an unknown hole · two lines', () => {
    expect(() => parseSeatRoles(`${base}display:\n  hand: { local: "hand", remote: "{seat} {host}" }\n`)).toThrow('display.hand.local takes {seat} only (and needs {seat})');
    expect(() => parseSeatRoles(`${base}display:\n  hand: { local: "{seat} {host}", remote: "{seat}" }\n`)).toThrow('display.hand.local takes {seat} only (and needs {seat})');
    expect(() => parseSeatRoles(`${base}display:\n  hand: { local: "{seat}", remote: "{seat} {cell}" }\n`)).toThrow('display.hand.remote takes {seat} and {host} only (and needs {seat})');
    expect(() => parseSeatRoles(`${base}display:\n  hand: { local: "a\\n{seat}", remote: "{seat}" }\n`)).toThrow('display.hand.local must be one short line');
  });
});
