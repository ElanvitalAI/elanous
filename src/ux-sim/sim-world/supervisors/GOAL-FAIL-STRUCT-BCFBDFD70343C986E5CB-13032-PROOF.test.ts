import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FAIL-STRUCT-BCFBDFD70343C986E5CB-13032-PROOF.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';

test('security changes cannot ship or open a PR through the subagent capsule', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-proof-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('done-when scene passes both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-proof-engines-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'security-proof', worldId: 'supervisors', only: 'SCENE-AUTHOR-A05122F67E4C06796043F08A-REST-OPEN', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
