import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doctorRxCases, runDoctorRx } from './doctor-rx-order.js';

import { rxOrder } from '../../../kit/bottleneck-doctor/rx-order.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { loadRxLeverPolicy } from '../../../kit/elan-organ/rx-sub-hook.js';

for (const scene of doctorRxCases) {
  const [cause, , , , exhausted, stalled] = scene;
  test(`DOCTOR-RX-OPEN-73H-LADDER-EXHAUSTED · ${cause} · ${exhausted ? 'spent' : 'rung'} · ${stalled ? 'stalled' : 'fresh'}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'doctor-orders-'));
    try { expect(await runDoctorRx({ universeRoot, cases: [scene] })).toEqual({ ok: true }); }
    finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}

test('a missing rule or unowned authority cannot produce a stage order', () => {
  const ladder = loadDoctor().policy.escalation!;
  const row = { stage: 'land', cause_key: 'land-park-conflict' };
  expect(rxOrder(row, ladder, loadRxLeverPolicy().levers, () => new Set(['land-repair']))).toEqual({
    to: 'TRAIN-MANAGER', ref: 'act:land-repair', action: 'Run land-repair-lane (land-repair)',
  });
  expect(rxOrder(row, ladder, {}, () => null)).toMatchObject({ noDoor: expect.stringContaining('No lever') });
  expect(rxOrder(row, ladder, loadRxLeverPolicy().levers, () => new Set())).toMatchObject({ noDoor: expect.stringContaining('does not own') });
});
