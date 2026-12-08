import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bulletinFires } from './op-bulletin-idle-seats-noise.js';

test('idle seat churn yields only regular bulletin fires over two hours', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-bulletin-'));
  try {
    expect(await bulletinFires(root, false)).toEqual({
      minutes: [0, 30, 60, 90, 120],
      causes: ['predicate', 'max-wait', 'max-wait', 'max-wait', 'max-wait'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
