import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from './simkit/pack-ref.js';
import { runSimWorlds } from './sim-world/kernel.js';
import { countSource } from '../../scripts/ratchets/llm-catalog-literals.js';

test('PR 58875 proof keeps model IDs in the catalog', () => {
  const source = readFileSync(new URL('./sim-world/supervisors/REBUILD-PR-58875-PROOF.ts', import.meta.url), 'utf8');
  expect(countSource(source)).toBe(0);
});

test('PR 58875 proof is discoverable and passes both engines', async () => {
  const id = 'REBUILD-PR-58875-PROOF';
  expect(resolveSimKitPackRef(`supervisors/${id}`).scenes).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'rebuild-58875-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'rebuild-58875', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
