import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('promise-kept-fleet-pr-open-ready verifies salvagePush, shipGoalText, and HQ shipping on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'promise-kept-pr-ready-'));
  try {
    const result = await runSimWorlds({
      worldId: 'fleet',
      seed: 1,
      engine: 'both',
      only: 'PROMISE-KEPT-FLEET-PR-OPEN-READY',
      stateRoot: root,
      runId: 'promise-kept-ready',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
