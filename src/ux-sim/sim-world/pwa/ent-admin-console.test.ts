import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('isolated organization CLI data renders in the admin view', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'ent-admin-console-'));
  try {
    for (const seed of [1, 2, 3]) { // Source: ENT-ADMIN-CONSOLE proof_budget seeds.
      const result = await runSimWorlds({ worldId: 'pwa', only: 'ENT-ADMIN-CONSOLE', engine: 'legacy', seed, stateRoot, runId: `ent-admin-console-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toHaveLength(1);
      const row = result.scenarios[0]!;
      expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'pwa.ent-admin-console', data: { seat: true, code: true, credit: true, pod: true, locked: true, applied: true, denied: true } }));
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000); // Source: test/rules-contract.test.ts live gate bound.
