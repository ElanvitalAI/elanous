import { expect, test } from 'bun:test';
import { guardReceiptArch, x64Sensitive } from './win-receipt-runner-target.js';

const base = { number: 1, files: ['src/land-graph/win-x64-test.ts'], labels: ['x64-sensitive'], title: 'plain', body: '' };

test('x64Sensitive via policy paths/labels', () => {
  expect(x64Sensitive(base)).toBe(true);
  expect(x64Sensitive({ ...base, files: ['src/ux/foo.ts'], labels: [] })).toBe(false);
  expect(x64Sensitive({ ...base, files: ['src/ux/foo.ts'], title: '[x64-sensitive] fix', labels: [] })).toBe(true);
});

test('guardReceiptArch: no arch passes', () => {
  expect(guardReceiptArch(undefined, base)).toBeUndefined();
});

test('guardReceiptArch: bad value refused', () => {
  expect(guardReceiptArch('x64', base)).toContain('--arch must be arm64 or x86_64');
});

test('guardReceiptArch: arm64 on x64-sensitive PR refused', () => {
  expect(guardReceiptArch('arm64', base)).toContain('refusing to record an arm64 receipt');
});

test('guardReceiptArch: arm64 on non-sensitive PR ok; x86_64 always ok', () => {
  expect(guardReceiptArch('arm64', { ...base, files: ['src/ux/foo.ts'], labels: [] })).toBeUndefined();
  expect(guardReceiptArch('x86_64', base)).toBeUndefined();
});
