import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { runKnowhowTransferPipe } from './knowhow-transfer-pipe.js';

function makeCtx(root: string, seed: number) {
  const universeRoot = join(root, '.universe', `KNOWHOW-TRANSFER-PIPE-s${seed}`);
  const recorder = createSimWorldRecorder({
    dir: join(root, `run-s${seed}`),
    world: 'supervisors',
    scenario: 'KNOWHOW-TRANSFER-PIPE',
    engine: 'graph',
    seed,
  });
  return {
    world: 'supervisors',
    scenarioId: 'KNOWHOW-TRANSFER-PIPE',
    seed,
    engine: 'graph' as const,
    universeRoot,
    recorder,
    readProduct: () => '',
    random: () => 0.5,
    device: <T>(): T => { throw new Error('unused'); },
  };
}

test('E1: mid-scene C3 KPI failure cleans up opened resources in finally and runs green again in the same process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ktp-e1-'));
  try {
    const ctx1 = makeCtx(root, 1);
    const failed = await runKnowhowTransferPipe(ctx1, { injectUnprovenCard: true });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.diff).toContain('C3(');
    expect(existsSync(join(ctx1.universeRoot, 'knowhow-transfer-pipe-s1'))).toBe(false);

    // Same process, same seed: must run green cleanly after the mid-scene C3 failure.
    const ctx2 = makeCtx(root, 1);
    const passed = await runKnowhowTransferPipe(ctx2);
    expect(passed).toEqual({ ok: true });
    expect(existsSync(join(ctx2.universeRoot, 'knowhow-transfer-pipe-s1'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
