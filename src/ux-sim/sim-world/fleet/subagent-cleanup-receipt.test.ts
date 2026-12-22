import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupReceiptScene } from './subagent-cleanup-receipt.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'cleanup-receipt-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
for (const kind of ['light', 'failed'] as const) test(`folder receipt matches the disk: ${kind}`, () => inRoot(async root => {
  expect(await cleanupReceiptScene(root, kind)).toMatchObject({ ok: true });
}), 60_000);
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CAPSULE-CLEANUP-RECEIPT-PROOF',
    stateRoot: root, runId: 'cleanup-receipt', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
