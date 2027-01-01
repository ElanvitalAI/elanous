import { expect, test } from 'bun:test';
import { decideApp } from './decide.js';
import { decideLadder } from './ladder.js';
import { loadAppRules } from './load.js';

const rules = loadAppRules();
const booking = decideApp({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' }, rules);
test('chooses native unless a durable queue is explicitly required', () => {
  expect(decideLadder(booking)).toEqual({ step: 'a', why: 'This computer can run the app natively.', needs: ['This computer'] });
  expect(decideLadder(booking, ['A queue is optional.']).step).toBe('a');
  const requirement = '주문 알림은 서버가 다시 켜져도 빠지면 안 됨';
  expect(decideLadder(booking, [requirement])).toMatchObject({ step: 'b', why: `“${requirement}” requires a durable queue.` });
  expect(decideLadder(booking, ['A queue must survive a restart.']).step).toBe('b');
});
test('a joined machine remains necessary when the rules require availability while this one is off', () => {
  const always = decideApp({ audience: 'link', storage: 'records', money: 'no', availability: 'always' }, rules);
  expect(decideLadder(always, ['A queue must survive a restart.']).step).toBe('c');
});
