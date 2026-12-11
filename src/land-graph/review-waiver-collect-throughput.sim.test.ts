// REVIEW-WAIVER-COLLECT-THROUGHPUT — the cell's proof command: runs the scene judge/REVIEW-WAIVER-COLLECT-THROUGHPUT
// (406 open PRs · 107 FAIL · 20 s admissions · the 6 p0 ⊕ over-strict PRs measured first on their current head).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

test('REVIEW-WAIVER-COLLECT-THROUGHPUT: p0 lane ⊕ over-strict PRs are measured and judged in the first tick', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-collect-throughput-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'judge', seed: 1, engine: 'both', only: 'REVIEW-WAIVER-COLLECT-THROUGHPUT',
      expectBaseFile: null, runId: 'review-waiver-collect-throughput', stateRoot, isolate: 'inline',
    });
    expect(summary.scenarios.map((row) => row.verdict)).toEqual(['pass', 'pass']);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('review-waiver-collect-throughput:run');
    expect(events).toContain('"priority":{"cached":0,"commentReads":20,"held":0,"lane":3,"measured":6,"overStrict":3,"refreshed":1,"settled":0}');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
