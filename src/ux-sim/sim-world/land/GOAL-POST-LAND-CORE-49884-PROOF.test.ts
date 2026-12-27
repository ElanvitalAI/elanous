import { expect, test } from 'bun:test';
import type { Failure } from '../../../kit/failure-inbox/index.js';
import { assertUnrelatedUnresolved } from './GOAL-POST-LAND-CORE-49884-PROOF.js';

const row = (status: Failure['status']): Failure => ({
  id: status, kind: 'test', ref: 'unrelated', by: 'sim', line: 'unrelated',
  submitted: 1, count: 1, status,
});

test('unrelated failures reject a closed row even after an open row', () => {
  expect(() => assertUnrelatedUnresolved([row('new'), row('routed'), row('fixing')])).not.toThrow();
  expect(() => assertUnrelatedUnresolved([row('new'), row('closed')])).toThrow();
});
