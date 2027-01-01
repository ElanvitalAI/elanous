import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

for (const id of [
  'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-PREFLIGHT-COMPATIBILITY-REST-E1-REST-E1',
  'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-PREFLIGHT-COMPATIBILITY-REST-E1-REST-U1',
  'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-REMAINING-REST-REMAINING-REST-E1',
]) {
  test(id, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'host-literal-scenes-'));
    try {
      const result = await runSimWorlds({ stateRoot, runId: 'host-literal-scenes', worldId: 'supervisors', only: id, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => ({ actual: row.actual, verdict: row.verdict }))).toEqual([
        { actual: 'pass', verdict: 'pass' },
        { actual: 'pass', verdict: 'pass' },
      ]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 240000);
}

test('repair proof preserves host choices and metric compatibility', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63444-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-63444', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63444-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #63444

test('host choices and literal boundaries in both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-literal-proof-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'proof-63444', worldId: 'supervisors', only: 'REBUILD-PR-63444-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
