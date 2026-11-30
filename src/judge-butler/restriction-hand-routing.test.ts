import { expect, test } from 'bun:test';
import { inJudgeDomain, type HandIn } from './body.js';

const hand: HandIn = { id: 1, rootId: 1, sender: 'HAND-01', receiver: 'TC', blockedSeat: 'HAND-01', cell: 'C-1', reason: '제한 충돌', refs: [], createdAtMs: 0, body: '' };
test('explicit conflicts reach butler from other domains, never intercept ordinary hands or OP forwards', () => {
  expect(inJudgeDomain(hand)).toBe(true);
  expect(inJudgeDomain({ ...hand, reason: 'ordinary task' })).toBe(false);
  expect(inJudgeDomain({ ...hand, receiver: 'OP', refs: ['hold:H-1'] })).toBe(false);
  expect(inJudgeDomain({ ...hand, sender: 'JUDGE-BUTLER' })).toBe(false);
  expect(inJudgeDomain({ ...hand, receiver: 'JUD', reason: 'ordinary task' })).toBe(true);
});
