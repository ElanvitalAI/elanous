import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the registered supervisor scene verifies sign-failed outbox retention and pinned main suite', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-review-body-caps-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'FU-MAIN-C9E71250C3DE2D351640-REST-OPEN',
      seed: 1,
      engine: 'legacy',
      runId: 'proof',
      stateRoot: root,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);
