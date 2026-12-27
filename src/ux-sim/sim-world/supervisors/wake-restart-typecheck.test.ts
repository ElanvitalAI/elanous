import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { wakeRestartTypeDiagnostics } from './wake-restart-typecheck.js';

test('wake restart failure branch narrows the actual outcome type', () => {
  expect(wakeRestartTypeDiagnostics(path => readFileSync(path, 'utf8'))).toEqual([]);
});

test('wake restart type check does not hide a failed read', () => {
  expect(() => wakeRestartTypeDiagnostics(() => { throw new Error('read failed'); })).toThrow('read failed');
});
