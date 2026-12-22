import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('SMS events auto-fill both sources with origin refusal and zero value exposure', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sms-otp-ladder-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'ops', packRoot: SIM_WORLD_PACK_ROOT,
      only: 'BROWSER-SMS-OTP-LADDER', seed: 1, engine: 'both', runDir,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/browser-sms-otp-ladder.json'), expectBaseFile: null });
    expect(result.rows.map(row => row.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
