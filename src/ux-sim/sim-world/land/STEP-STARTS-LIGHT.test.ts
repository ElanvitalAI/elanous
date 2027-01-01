// 출처: 12-28, 60 runs of direct-land (772 steps): 2.52 s in the middle between the start of a step and its first command.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { starts } from './STEP-STARTS-LIGHT.js';
test('a step loads what it needs and answers as before', () => {
  const root = mkdtempSync(join(tmpdir(), 'step-light-'));
  try { expect(starts(root).errors).toEqual([]); } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
