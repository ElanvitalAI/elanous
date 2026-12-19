import { expect, test } from 'bun:test';
import { crownSeat, DIRECTOR_SEAT, isOpFaceSeat, OP_FACE_SEATS, OP_ORGAN } from './director-seat.js';
import { authorizeSeatControl, authorizeSeatProviderControl } from './seat-control.js';
import { seatActorRole, seatModelWriter } from './seat-model-desired.js';
import { goalSetterVerdict } from '../session-autopilot/crown-goal-apply.js';

test('DIRECTOR and (until the cutover ends) OP act as the OP seat; nothing else does', () => {
  expect(OP_FACE_SEATS).toEqual([DIRECTOR_SEAT, OP_ORGAN]);
  for (const s of ['DIRECTOR', 'director', ' OP ']) expect(isOpFaceSeat(s)).toBe(true);
  for (const s of ['CLAUDE-OP', 'OPC', 'OP-SHADOW', 'TC', '', null, undefined]) expect(isOpFaceSeat(s)).toBe(false);
});

test('a CEO request goes to DIRECTOR once its row is registered, else OP (unreadable registry = OP)', () => {
  expect(crownSeat(() => [{ address: 'OP' }])).toBe('OP');
  expect(crownSeat(() => [{ address: 'OP' }, { address: 'DIRECTOR' }])).toBe('DIRECTOR');
  expect(crownSeat(() => [])).toBe('OP');
  expect(crownSeat(() => { throw new Error('torn'); })).toBe('OP');
});

test('DIRECTOR inherits the OP seat rights: seat model writer · world role · seat control · goal setter', () => {
  expect(seatModelWriter('DIRECTOR')).toBe('OP');
  expect(seatActorRole('DIRECTOR')).toBe('op');
  expect(seatModelWriter('TC')).toBeNull();
  expect(authorizeSeatControl({ sender: 'DIRECTOR', target: 'TC', sameHost: true })).toBe(true);
  expect(authorizeSeatControl({ sender: 'DIRECTOR', target: 'TC', sameHost: false })).toBe(false);
  expect(authorizeSeatProviderControl({ sender: 'DIRECTOR', target: 'TC', sameHost: true })).toBe(true);
  expect(authorizeSeatProviderControl({ sender: 'HAND-01', target: 'TC', sameHost: true })).toBe(false);
  expect(goalSetterVerdict({ sender: 'DIRECTOR', seat: 'HAND-01' })).toEqual({ ok: true, by: 'hq' });
});
