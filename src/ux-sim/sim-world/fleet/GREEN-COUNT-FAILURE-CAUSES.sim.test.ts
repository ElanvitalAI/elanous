import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from './GREEN-COUNT-FAILURE-CAUSES.js';
test('90 failures and 19 handed-over results in one harvest', () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-count-'));
  try { expect(check({ universeRoot } as never)).toBeNull(); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
