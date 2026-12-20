import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The land binder reads this expect shard's cell line. A code-less JSON edit still needs a focused test. */
test('COORD-ACT-BODY-COMMON expect shard names its own cell', () => {
  const root = resolve(import.meta.dir, '../../../../..');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/COORD-ACT-BODY-COMMON.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string; cell?: string }>;
  };
  const entry = doc.entries?.['supervisors/COORD-ACT-BODY-COMMON'];
  expect(entry?.expect).toBe('green');
  expect(entry?.cell).toBe('COORD-ACT-BODY-COMMON');
});
