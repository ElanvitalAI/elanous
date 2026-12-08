import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDispatchFilter } from './dsp-lesson-filter-direct-assign.js';

test('DSP excludes hands named by operational lesson text or excludeSeats and rechecks WIP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsp-dispatch-filter-'));
  try {
    expect(await runDispatchFilter(root)).toEqual({
      candidates: ['READY-A@HAND-SIM-FREE', 'READY-B@HAND-SIM-RACE'],
      accepted: [true, false, false, false, false, false],
      hints: ['READY-A@HAND-SIM-FREE'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
