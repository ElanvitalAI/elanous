import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('a newer FAIL replaces the late card and an AI outage still yields a template waiver', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-race-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', seed: 1, engine: 'graph', only: 'REVIEW-WAIVER-RACE-AI-FALLBACK',
      expectBaseFile: null, runId: 'review-waiver-race-ai-fallback', stateRoot,
      packRoot: resolve(import.meta.dir, '../../worlds'), isolate: 'inline',
    });
    expect(summary.scenarios).toMatchObject([{
      scenario: 'REVIEW-WAIVER-RACE-AI-FALLBACK', expected: 'green', actual: 'pass', verdict: 'pass',
    }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
