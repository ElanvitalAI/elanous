import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { evaluateScene } from './GOAL-FAIL-STRUCT-B57D5757392989BC79BB-344-PROOF.js';

test('interrupted deadline is stale without restart but fresh after recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-stale-344-'));
  try {
    const disabled = await evaluateScene(join(root, 'disabled'), true);
    const enabled = await evaluateScene(join(root, 'enabled'));
    expect(disabled.result.stale).toBe(true);
    expect(disabled.verdict.ok).toBe(false);
    expect(enabled.result.stale).toBe(false);
    expect(enabled.verdict.ok).toBe(true);
    expect(enabled.result.restart.starts).toEqual(['steward-mail condition', 'steward-mail max-wait']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supervisors regression scene is green on three seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-organ-stale-344-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-FAIL-STRUCT-B57D5757392989BC79BB-344-PROOF',
      seeds: [1, 2, 3], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
