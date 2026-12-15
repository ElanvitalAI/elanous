import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('GRANT-RUNPOD-IMAGE-TO-3D done-when through both SimKit engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'grant-runpod-sim-'));
  try {
    const result = await runSimKit({
      ref: 'simkit/grant-runpod-image-to-3d', seeds: [1, 2, 3], isolate: 'inline', parent, publish: () => null, sourceHead: null,
    });
    expect({ verdict: result.receipt.verdict, why: result.receipt.why }).toEqual({ verdict: 'green', why: [] });
    expect(result.receipt.totals).toMatchObject({ runs: 12, pass: 12, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000); // HQ 재실행에서 5.5초가 걸려 기본 5초를 초과했다.
