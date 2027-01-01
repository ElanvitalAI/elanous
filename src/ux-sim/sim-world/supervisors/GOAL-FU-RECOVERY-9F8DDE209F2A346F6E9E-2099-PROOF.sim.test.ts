import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// The reused elastic-fleet regression drives a 300-cell world through real
// review-loop ticks (15s+ per engine), so this test needs an explicit budget.
const testFn = (name: string, fn: () => Promise<void>) => test(name, fn, 60_000);
testFn('FU-RECOVERY-9F8DDE209F2A346F6E9E-2099 proof keeps device evidence out of the repair inbox on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-9f8dde-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-RECOVERY-9F8DDE209F2A346F6E9E-2099-PROOF', stateRoot, runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      // The device-inbox guard is asserted inside the reused scenario (a pass
      // verdict means no "REVIEW fleet unavailable for device-" row was minted);
      // this outer witness confirms the real fleet dispatch tick actually ran.
      // Source: #52603 — at least one fleet tick witnesses the device-evidence regression.
      expect(events.filter(e => e.kind === 'review.fleet').length).toBeGreaterThanOrEqual(1);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
