// HOT-FILE-SPLIT-ORCHESTRATOR-A3B641 — the split scene in its own file: importing the sim kernel into
// src/self-implement/orchestrator.test.ts slowed its runSelfImplement cases past their timeouts.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { orchestratorHotSplitSeeds } from './orchestrator-hot-split.js';

test('orchestrator split records lower seven-day overlap in both engines across three seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'orchestrator-hot-split-'));
  try {
    for (const seed of orchestratorHotSplitSeeds) {
      const report = await runSimWorlds({
        worldId: 'self-implement', only: 'HOT-FILE-SPLIT-ORCHESTRATOR-A3B641',
        stateRoot, runId: `orchestrator-hot-split-${seed}`, engine: 'both', seed, isolate: 'inline', expectBaseFile: null,
      });
      expect(report.scenarios.map(({ engine, verdict }) => [engine, verdict])).toEqual([
        ['legacy', 'pass'], ['graph', 'pass'],
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
