import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('one TerminalView renders three modes and the legacy views have zero importers', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'desktop-legacy-term-view-merge-'));
  try {
    for (const seed of [1, 2, 3]) { // Source: DESKTOP-LEGACY-TERM-VIEW-MERGE proof_budget seeds.
      const result = await runSimWorlds({ worldId: 'pwa', only: 'DESKTOP-LEGACY-TERM-VIEW-MERGE', engine: 'legacy', seed, stateRoot, runId: `desktop-legacy-term-view-merge-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toHaveLength(1);
      const row = result.scenarios[0]!;
      expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'pwa.desktop-legacy-term-view-merge', data: { own: true, attach: true, mirror: true, noNetworkOnRender: true, legacyGone: true, zeroImporters: true, lazyBound: true } }));
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000); // Source: test/rules-contract.test.ts live gate bound.
