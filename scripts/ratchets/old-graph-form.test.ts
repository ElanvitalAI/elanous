import { expect, test } from 'bun:test';
import { checkOldGraphForm } from './old-graph-form.js';
import { resolve } from 'node:path';

test('old graph form never gains a new path', () => {
  expect(checkOldGraphForm(resolve(import.meta.dir, '../..'), process.env.ELANOUS_GATE_BASE_SHA || 'origin/main')).toEqual([]);
});
