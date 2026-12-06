import { expect, test } from 'bun:test';
import { evaluatePracticeGate } from './kd-desktop-practice-gate.js';

test('the practice gate cannot pass without the evidence packet', () => {
  expect(evaluatePracticeGate({
    classStartsAt: Date.parse('2027-01-04T10:00:00+09:00'),
    publishedInstaller: 'release-0.4.7.exe',
    requiredDefectIds: [],
    greenDefects: [],
    runs: [],
  })).toEqual({
    ok: false,
    runs: [],
    problems: ['defects', 'shipment', 'pcs'],
  });
});
