import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('all blocked reviewers produce a refusal instead of dispatch', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-supply-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', seed: 1, engine: 'graph', only: 'REVIEW-SUPPLY-ALL-BLOCKED-NO-FALLBACK',
      expectBaseFile: null, runId: 'review-supply-test', stateRoot, packRoot: resolve(import.meta.dir, '../../worlds'), isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);
