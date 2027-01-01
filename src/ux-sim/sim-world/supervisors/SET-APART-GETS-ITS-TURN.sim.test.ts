import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { seatsFull, startsUsedUp } from './SET-APART-GETS-ITS-TURN.js';

for (const run of [startsUsedUp, seatsFull]) test(run.name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'set-apart-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the spacing of starts is an operating value', () => {
  const key = 'trigger-registry.yaml#run_concurrency.start_rate.';
  expect([opsNumber(key + 'spacing_sec'), opsNumber(key + 'pace_until_sec')]).toEqual([2, 54]);
});
