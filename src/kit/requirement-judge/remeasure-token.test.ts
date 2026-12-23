import { expect, test } from 'bun:test';
import { remeasureToken } from './sim-run.js';

const receipt = (over: object) => ({ dir: '/seat/PREGATE-RED/52191-10e4ec819581-host', focusedFiles: 1, focused: null, ...over });

test('a receipt whose check died before a test ran is measured again, a few times per head', () => {
  const key = '52191:10e4ec819581', token = '52191-10e4ec819581-host';
  expect(remeasureToken(receipt({}), key, {}, 3)).toBe(token);
  expect(remeasureToken(receipt({}), key, { [`remeasure:${key}:${token}`]: 'asked' }, 3)).toBeUndefined();
  expect(remeasureToken(receipt({}), key, { [`remeasure:${key}:a`]: '', [`remeasure:${key}:b`]: '', [`remeasure:${key}:c`]: '' }, 3)).toBeUndefined();
});

test('a receipt that names no test, a pass and an absent receipt are not measured again; a failure is', () => {
  const ask = (r: Parameters<typeof remeasureToken>[0]) => remeasureToken(r, 'k', {}, 3) !== undefined;
  expect([receipt({ focusedFiles: 0 }), receipt({ focused: { pass: 3, fail: 0 } }), receipt({ focused: { exit: 0 } }), null].map(ask)).toEqual([false, false, false, false]);
  expect([receipt({ focused: { pass: 3, fail: 1 } }), receipt({ focused: { exit: 1 } })].map(ask)).toEqual([true, true]);
});
