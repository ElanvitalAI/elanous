import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercise } from './bottleneck-night-1207.js';

test('12-07 night: owner delivery, recovery, overload hold, eight KPI rows, and refused brains', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bottleneck-night-'));
  try {
    expect(await exercise(root)).toMatchObject({ stage: 'supply', review: 'review', droppedRows: 8, missed: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
