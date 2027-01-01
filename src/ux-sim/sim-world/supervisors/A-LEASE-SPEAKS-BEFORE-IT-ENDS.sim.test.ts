import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leaseScene } from './A-LEASE-SPEAKS-BEFORE-IT-ENDS.js';

test('a lease is renewed or spoken of before it ends; an ended key of an optional tool ends no body', () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-speaks-'));
  try { mkdirSync(join(root, 'hq')); expect(leaseScene(root).ended.ran).toBe('ran'); } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
