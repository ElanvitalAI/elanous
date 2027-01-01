import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './POST-LAND-SCORER-SETTLES-SECURITY4.js';
import { runSimKit } from '../../simkit/run.js';

test('post-land scorer settles a synthetic test board', async () => {
  const root = mkdtempSync(join(tmpdir(), 'settle-security-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

for (const scene of ['GOAL-POST-LAND-SCORER-SETTLES-SECURITY4-PROOF', 'POST-LAND-SCORER-SETTLES-SECURITY4']) {
  test(`${scene} is green in both simulation engines`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'settle-simkit-'));
    try {
      const result = await runSimKit({ ref: `judge/${scene}`, seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
      expect(result.receipt.why).toEqual([]);
      expect(result.receipt.verdict).toBe('green');
      expect(result.receipt.runs[0]?.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
    } finally { rmSync(parent, { recursive: true, force: true }); }
  }, 120_000);
}
