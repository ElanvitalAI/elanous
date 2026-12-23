import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvedFirst, cutsAtGreen, oldApprovalEnds } from './rail-cuts-at-green.js';

for (const [name, red] of [['stops only at a GREEN commit', cutsAtGreen], ['the approved range goes first', approvedFirst], ['an old approval ends with the question', oldApprovalEnds]] as const) test(name, () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-cuts-'));
  try { expect(red(root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
