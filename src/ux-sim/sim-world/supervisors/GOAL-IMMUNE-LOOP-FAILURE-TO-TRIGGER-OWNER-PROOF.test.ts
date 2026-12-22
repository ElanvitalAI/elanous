import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveOwnerHandoff } from './GOAL-IMMUNE-LOOP-FAILURE-TO-TRIGGER-OWNER-PROOF.js';

test('synthetic loop failure reaches the registered trigger owner, dedupes and closes with proof', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loop-owner-proof-'));
  try {
    expect(await proveOwnerHandoff(root)).toEqual({
      owners: ['FIXTURE-OWNER-A', 'FIXTURE-OWNER-B', 'SUPPLY', 'HEAL'], repeatedCount: 2, closed: 'closed',
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
