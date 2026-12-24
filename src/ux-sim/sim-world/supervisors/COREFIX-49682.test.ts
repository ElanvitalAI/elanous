import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFaults } from './COREFIX-49682.js';

test('live audit repairs each reported ownerless fault', () => {
  const root = mkdtempSync(join(tmpdir(), 'corefix-49682-'));
  try { expect(checkFaults(root)).toEqual([]); } finally { rmSync(root, { recursive: true, force: true }); }
});
