import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/GOAL-CODEX-NEAR-FULL-GETS-SHORT-WORK-PROOF.js';

test('a nearly full account gets short work only, while another subscription can take the long one', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'near-full-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
