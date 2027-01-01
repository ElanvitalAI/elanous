import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('document screen build proof runs on the supervisor engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'document-build-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-MAIN-BROKEN-WEB-BUILD-F5DB222C4BB9-PROOF', stateRoot: root, runId: 'document-build-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: src/ux-sim/goal-main-broken-web-build-402fae8d69c4-proof.test.ts
