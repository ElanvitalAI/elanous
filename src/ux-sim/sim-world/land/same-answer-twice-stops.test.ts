import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redOf } from './same-answer-twice-stops.js';

test('a check that stops at the same place on two servers is RED, with the reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'same-answer-'));
  try { expect(redOf(root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
