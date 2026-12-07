import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

import { assessGraphDefaultWatch, type GraphDefaultWatchEvidence } from './graph-default-watch-evidence.js';

import { syntheticWatch } from './graph-default-watch.js';

test('reconciles the installed release, both run inventories and independent evidence', () => {
  expect(assessGraphDefaultWatch(syntheticWatch)).toMatchObject({
    ok: true, firstRunIds: { ta: 'ta-1', 'self-dev': 'dev-1' },
    total: 2, success: 2, failure: 0, nonGraph: 0, unresolved: 0,
  });
});

test('runs the registered graph-default watch scene through the SimKit kernel', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'graph-default-watch-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'harness', runId: 'graph-default-watch-test', only: 'HARNESS-GRAPH-DEFAULT-WATCH',
      seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null,
    });
    expect(summary.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
      .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
