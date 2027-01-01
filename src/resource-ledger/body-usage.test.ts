import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchBodyGib, treeBodyUsage } from './body-usage.js';
test('scratch usage and invalid pid', () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-cost-usage-'));
  try {
    writeFileSync(join(dir, 'sample.bin'), 'hello');
    expect(scratchBodyGib(dir)).not.toBeNull();
    expect(treeBodyUsage(-1)).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
