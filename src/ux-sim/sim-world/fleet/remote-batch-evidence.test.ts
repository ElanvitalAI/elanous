import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { remoteBatchEvidenceScene } from './remote-batch-evidence.js';

test('a GREEN gate receipt precedes successful harvest of the same remote batch', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'remote-batch-evidence-'));
  const evidence: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: {
      event(kind: string, data: unknown) {
        if (kind === 'fleet.evidence') evidence.push(data);
      },
    } } as SimWorldScenarioContext;
    expect(await remoteBatchEvidenceScene.run(ctx)).toEqual({ ok: true });
    expect(evidence).toEqual([
      { kind: 'gate', host: 'sim-gate', verdict: 'GREEN' },
      { kind: 'batch', sourceHost: 'sim-source', destinationHost: 'sim-destination', runId: 'fc-202612070000-10' },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
